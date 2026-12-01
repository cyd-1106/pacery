use tauri::Manager;

mod archive;
mod areas;
mod backup;
#[cfg(target_os = "macos")]
mod desktop;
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

fn localized(english: &str, chinese: &str) -> String {
    #[cfg(target_os = "macos")]
    return desktop::localized(english, chinese);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = chinese;
        english.into()
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(desktop::menu)
        .on_menu_event(desktop::menu_event);

    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let directory = app.path().app_data_dir()?;
            let connection = (|| {
                std::fs::create_dir_all(&directory)?;
                persistence::open(&directory.join("pacery.sqlite3"))
            })()
            .inspect_err(|_| {
                #[cfg(target_os = "macos")]
                desktop::show_storage_error();
            })?;
            app.manage(inbox::InboxStore::new(connection));
            #[cfg(target_os = "macos")]
            {
                desktop::setup(app.handle())?;
                quick_entry::setup(app.handle(), &directory)?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            #[cfg(target_os = "macos")]
            desktop::set_workspace_menu_actions,
            #[cfg(target_os = "macos")]
            quick_entry::open_quick_entry,
            #[cfg(target_os = "macos")]
            quick_entry::open_quick_entry_shortcut_settings,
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
            search::resolve_quick_find,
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
            inbox::list_trash_origins,
            inbox::purge_trashed_tasks,
            inbox::task_history_state,
            inbox::replay_task_history
        ])
        .build(tauri::generate_context!())
        .expect("error while initializing Pacery")
        .run(|_app, _event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } = _event
                && let Err(error) = desktop::show_workspace(_app)
            {
                eprintln!("Could not reopen the workspace: {error}");
            }
        });
}
