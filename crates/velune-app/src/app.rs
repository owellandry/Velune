//! Shared state of one running Velune: the session, its watchers and the renderer.
use anyhow::{Context, Result, bail};
use velune_core::session::{Actor, Session, rehearse};
use velune_core::view;
use velune_render::{Camera, Headless, MeshData, Scene};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use tokio::sync::watch;

/// What agents are doing, shown live to the person.
#[derive(Clone, Serialize)]
pub struct Activity {
    pub n: u64,
    pub agent: String,
    pub text: String,
    pub ok: bool,
}

pub struct App {
    session: Mutex<Session>,
    /// (document revision, activity counter)
    pub changed: watch::Sender<(u64, u64)>,
    activity: Mutex<VecDeque<Activity>>,
    renderer: Mutex<Option<Headless>>,
    pub drafts: Mutex<crate::draft::Known>,
}

impl Default for App {
    fn default() -> Self {
        Self {
            session: Default::default(),
            changed: watch::Sender::new((0, 0)),
            activity: Default::default(),
            renderer: Default::default(),
            drafts: Default::default(),
        }
    }
}

impl App {
    pub fn session(&self) -> MutexGuard<'_, Session> {
        // A panic in one operation works on a copy, so the session behind the lock is still intact.
        self.session.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn call(&self, actor: &Actor, method: &str, params: Value) -> Result<Value> {
        // Pictures need the renderer, which the session does not know.
        if method == "export" && crate::video::is_video(&params) {
            if matches!(actor, Actor::Agent(_)) && self.session().needs_approval(method, &params)?.is_some() {
                bail!("a person has to approve files here; ask them to export the video from the file menu");
            }
            return crate::video::export(self, params);
        }
        // Heavy geometry is computed here, outside the lock; the real run then finds it in the cache.
        let plan = self.session().plan(method, &params);
        if let Some(p) = plan {
            rehearse(p, actor);
        }
        // So is a run of physics, which can take seconds.
        if let Some(t) = params["time"].as_f64() {
            let (ev, doc) = {
                let s = self.session();
                (s.evaluator().clone(), s.doc().clone())
            };
            let _ = velune_core::anim::at(&doc, &ev, t);
        }
        let (out, rev) = {
            let mut s = self.session();
            (s.call(actor, method, params), s.rev)
        };
        self.changed.send_if_modified(|c| std::mem::replace(&mut c.0, rev) != rev);
        out
    }

    pub fn human(&self, method: &str, params: Value) -> Result<Value> {
        self.call(&Actor::Human, method, params)
    }

    pub fn open_or_create(&self, path: &Path) -> Result<()> {
        let method = if path.exists() { "open" } else { "save" };
        self.human(method, json!({"path": path})).map(|_| ())
    }

    pub fn log(&self, agent: &str, text: String, ok: bool) {
        let mut a = self.activity.lock().unwrap();
        let n = a.back().map_or(1, |x| x.n + 1);
        a.push_back(Activity { n, agent: agent.into(), text, ok });
        if a.len() > 100 {
            a.pop_front();
        }
        self.changed.send_modify(|c| c.1 = n);
    }

    pub fn activity_since(&self, n: u64) -> Vec<Activity> {
        self.activity.lock().unwrap().iter().filter(|a| a.n > n).cloned().collect()
    }

    /// The whole animation for a renderer to play. Its meshes can be fetched by key afterwards.
    pub fn clip(&self) -> Result<Vec<u8>> {
        let (ev, doc) = {
            let s = self.session();
            (s.evaluator().clone(), s.doc().clone())
        };
        let (bytes, shapes) = view::bake(&ev, &doc)?;
        self.session().show(shapes);
        Ok(bytes)
    }

    pub fn renderer(&self) -> Result<MutexGuard<'_, Option<Headless>>> {
        let mut guard = self.renderer.lock().unwrap_or_else(|e| e.into_inner());
        if guard.is_none() {
            *guard = Some(Headless::new().context("no GPU adapter for rendering")?);
        }
        Ok(guard)
    }

    /// Gives the renderer the meshes and pictures it lacks and takes away the others.
    pub fn load(&self, r: &mut Headless, keys: HashSet<String>, scene: &Value) -> Result<()> {
        for k in &keys {
            if !r.renderer.has_mesh(k) {
                let mesh = self.session().mesh(k);
                r.renderer.set_mesh(k, MeshData::from_bytes(&mesh.context("the scene changed while rendering; try again")?.bytes())?);
            }
        }
        r.renderer.retain_meshes(&keys);
        for id in images(scene) {
            if let Some(i) = self.session().evaluator().images.lock().unwrap().get(&id).cloned() {
                r.renderer.set_image(&id, velune_core::io::image::SIZE, velune_core::io::image::SIZE, &i);
            }
        }
        Ok(())
    }

    /// Starts the graphics card while an agent thinks about its next step, because that takes most of a second.
    pub fn warm_up(self: &std::sync::Arc<Self>) {
        static ONCE: std::sync::Once = std::sync::Once::new();
        let app = self.clone();
        ONCE.call_once(|| {
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(3));
                if let Ok(mut r) = app.renderer() {
                    // An empty picture builds everything that does not depend on the scene.
                    let _ = r.as_mut().unwrap().pixels(&Camera::default(), 64, 64);
                }
            });
        });
    }

    /// Renders a scene (as produced by `view`) and returns the RGBA pixels of each camera.
    pub fn render(&self, scene: &Value, cameras: &[Camera], w: u32, h: u32) -> Result<Vec<Vec<u8>>> {
        let mut guard = self.renderer()?;
        let r = guard.as_mut().unwrap();
        let keys = scene["objects"].as_array().into_iter().flatten().filter_map(|o| o["mesh"].as_str().map(String::from)).collect();
        self.load(r, keys, scene)?;
        let scene = Scene::deserialize(scene)?;
        r.renderer.set_scene(scene);
        r.views(cameras, w, h)
    }
}

/// Ids of the pictures a scene uses.
pub fn images(scene: &Value) -> HashSet<String> {
    let used = scene["materials"].as_object().into_iter().flatten().filter_map(|(_, m)| m["texture"].as_str()?.strip_prefix("image:"));
    used.map(String::from).collect()
}

/// Per-user folder for the autosave and the note that lets `velune mcp` find the running app.
pub fn home() -> Result<PathBuf> {
    let dir = match std::env::var_os("VELUNE_HOME") {
        Some(d) => PathBuf::from(d),
        None => dirs::data_local_dir().context("no data folder on this system")?.join("Velune"),
    };
    std::fs::create_dir_all(&dir).with_context(|| format!("cannot create {}", dir.display()))?;
    Ok(dir)
}
