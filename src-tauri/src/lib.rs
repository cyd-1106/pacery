use std::sync::{Arc, Mutex};

use tauri::Manager;

mod inbox;
mod persistence;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let directory = app.path().app_data_dir()?;
            std::fs::create_dir_all(&directory)?;
            let connection = persistence::open(&directory.join("pacery.sqlite3"))?;
            app.manage(inbox::InboxStore(Arc::new(Mutex::new(connection))));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            inbox::list_inbox,
            inbox::capture_task,
            inbox::edit_task,
            inbox::save_task_checklist,
            inbox::change_task_lifecycle,
            inbox::list_task_history,
            inbox::list_trash,
            inbox::change_task_trash,
            inbox::purge_trashed_tasks
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
