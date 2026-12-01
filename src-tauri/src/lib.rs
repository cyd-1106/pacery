use tauri::Manager;

mod archive;
mod areas;
mod backup;
mod export;
mod headings;
mod inbox;
mod persistence;
mod project_lifecycle;
mod projects;
#[cfg(target_os = "macos")]
mod quick_entry;
mod schedule;
mod search;
mod tags;
mod task_history;
mod task_move;
mod today_order;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(app_menu).on_menu_event(|app, event| {
        use tauri::{Emitter, EventTarget};

        let direction = match event.id().as_ref() {
            "quick-entry-open" => {
                if let Err(error) = quick_entry::open(app) {
                    eprintln!("Could not open Quick Entry from the File menu: {error}");
                }
                return;
            }
            "task-undo" => "undo",
            "task-redo" => "redo",
            _ => return,
        };
        if let Err(error) = app.emit_to(
            EventTarget::webview_window("main"),
            "task-history-menu",
            direction,
        ) {
            eprintln!("Could not forward the Edit menu action: {error}");
        }
    });

    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let directory = app.path().app_data_dir()?;
            std::fs::create_dir_all(&directory)?;
            let connection = persistence::open(&directory.join("pacery.sqlite3"))?;
            app.manage(inbox::InboxStore::new(connection));
            #[cfg(target_os = "macos")]
            quick_entry::setup(app.handle(), &directory)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            #[cfg(target_os = "macos")]
            quick_entry::open_quick_entry,
            #[cfg(target_os = "macos")]
            quick_entry::finish_quick_entry,
            #[cfg(target_os = "macos")]
            quick_entry::quick_entry_shortcut,
            #[cfg(target_os = "macos")]
            quick_entry::change_quick_entry_shortcut,
            #[cfg(target_os = "macos")]
            inbox::quick_entry_options,
            #[cfg(target_os = "macos")]
            inbox::quick_entry_updates,
            #[cfg(target_os = "macos")]
            inbox::save_quick_entry,
            search::quick_find,
            tags::list_tags,
            inbox::edit_tags,
            inbox::move_tasks,
            headings::list_headings,
            headings::create_heading,
            headings::rename_heading,
            headings::move_heading,
            headings::preview_heading_delete,
            inbox::delete_heading,
            archive::list_archived_containers,
            archive::preview_area_archive,
            archive::archive_container,
            archive::restore_container,
            areas::list_areas,
            areas::create_area,
            areas::rename_area,
            areas::move_area,
            projects::list_projects,
            projects::create_project,
            projects::edit_project,
            projects::move_project,
            inbox::set_project_paused,
            inbox::set_tasks_paused,
            inbox::set_schedule,
            inbox::set_task_start_dates,
            inbox::get_today_order,
            inbox::reorder_today,
            inbox::preview_project_end,
            inbox::end_project,
            inbox::reopen_project,
            inbox::list_logbook,
            backup::create_backup,
            backup::preview_backup,
            inbox::restore_backup,
            inbox::discard_backup_preview,
            export::export_tasks,
            inbox::list_inbox,
            inbox::list_active_tasks,
            inbox::capture_task,
            inbox::edit_task,
            inbox::save_task_checklist,
            inbox::change_tasks,
            inbox::list_task_history,
            inbox::list_trash,
            inbox::purge_trashed_tasks,
            inbox::task_history_state,
            inbox::replay_task_history
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(target_os = "macos")]
fn app_menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, MenuItemKind};

    let menu = Menu::default(app)?;
    for item in menu.items()? {
        let MenuItemKind::Submenu(submenu) = item else {
            continue;
        };
        if submenu.text()? == "File" {
            submenu.prepend_items(&[&MenuItem::with_id(
                app,
                "quick-entry-open",
                "Quick Entry…",
                true,
                None::<&str>,
            )?])?;
            continue;
        }
        if submenu.text()? != "Edit" {
            continue;
        }

        // Tauri's default Edit menu starts with native Undo and Redo. Route their
        // shortcuts through the webview so the focused control owns the action.
        submenu.remove_at(0)?;
        submenu.remove_at(0)?;
        submenu.prepend_items(&[
            &MenuItem::with_id(app, "task-undo", "Undo", true, Some("Cmd+Z"))?,
            &MenuItem::with_id(app, "task-redo", "Redo", true, Some("Cmd+Shift+Z"))?,
        ])?;
        break;
    }
    Ok(menu)
}
