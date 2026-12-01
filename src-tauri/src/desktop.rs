use std::ffi::{CString, c_void};

use tauri::menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow, WindowEvent, Wry};

unsafe extern "C" {
    fn pacery_prefers_chinese() -> bool;
    fn pacery_show_storage_error();
    fn pacery_restore_workspace_frame(window: *mut c_void, identifier: *const std::ffi::c_char);
}

pub(crate) fn localized(english: &str, chinese: &str) -> String {
    // AppKit and WKWebView both start in the user's preferred language.
    if unsafe { pacery_prefers_chinese() } {
        chinese.into()
    } else {
        english.into()
    }
}

pub(crate) fn show_storage_error() {
    // Setup invokes the alert on the AppKit thread before startup exits.
    unsafe { pacery_show_storage_error() };
}

pub(crate) fn setup(app: &AppHandle) -> tauri::Result<()> {
    let Some(window) = app.get_webview_window("main") else {
        return Ok(());
    };
    if let Ok(identifier) = CString::new(app.config().identifier.as_str()) {
        // Setup runs on the AppKit thread, and Tauri owns the borrowed window.
        unsafe { pacery_restore_workspace_frame(window.ns_window()?, identifier.as_ptr()) };
    }
    let target = window.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            if let Err(error) = target.hide() {
                eprintln!("Could not close the workspace window: {error}");
            }
        }
    });
    Ok(())
}

pub(crate) fn show_workspace(app: &AppHandle) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window("main") {
        window.unminimize()?;
        window.show()?;
        window.set_focus()?;
    }
    Ok(())
}

fn focused_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.webview_windows()
        .into_values()
        .find(|window| window.is_focused().unwrap_or(false))
}

pub(crate) fn menu_event(app: &AppHandle, event: tauri::menu::MenuEvent) {
    let result = match event.id().as_ref() {
        "quick-entry-open" => crate::quick_entry::open(app),
        "show-workspace" => show_workspace(app),
        direction @ ("task-undo" | "task-redo") => focused_window(app).map_or(Ok(()), |window| {
            window.emit_to(
                tauri::EventTarget::webview_window(window.label()),
                "task-history-menu",
                if direction == "task-undo" {
                    "undo"
                } else {
                    "redo"
                },
            )
        }),
        id => {
            let Some(percent) = id
                .strip_prefix("zoom-")
                .and_then(|value| value.parse::<u16>().ok())
            else {
                return;
            };
            focused_window(app).map_or(Ok(()), |window| window.set_zoom(f64::from(percent) / 100.0))
        }
    };
    if let Err(error) = result {
        eprintln!("Could not perform the menu action: {error}");
    }
}

pub(crate) fn menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::default(app)?;
    for item in menu.items()? {
        let MenuItemKind::Submenu(submenu) = item else {
            continue;
        };
        match submenu.text()?.as_str() {
            "File" => {
                submenu.prepend_items(&[
                    &MenuItem::with_id(
                        app,
                        "quick-entry-open",
                        localized("Quick Entry…", "快速录入…"),
                        true,
                        None::<&str>,
                    )?,
                    &MenuItem::with_id(
                        app,
                        "show-workspace",
                        localized("Show Workspace", "显示工作区"),
                        true,
                        None::<&str>,
                    )?,
                    &PredefinedMenuItem::separator(app)?,
                ])?;
                submenu.set_text(localized("File", "文件"))?;
            }
            "Edit" => {
                // WebKit owns editing undo in text controls. The workspace owns business undo.
                submenu.remove_at(0)?;
                submenu.remove_at(0)?;
                submenu.prepend_items(&[
                    &MenuItem::with_id(
                        app,
                        "task-undo",
                        localized("Undo", "撤销"),
                        true,
                        Some("Cmd+Z"),
                    )?,
                    &MenuItem::with_id(
                        app,
                        "task-redo",
                        localized("Redo", "重做"),
                        true,
                        Some("Cmd+Shift+Z"),
                    )?,
                ])?;
                submenu.set_text(localized("Edit", "编辑"))?;
            }
            "View" => {
                let zoom = Submenu::new(app, localized("Content Zoom", "内容缩放"), true)?;
                for percent in [100, 125, 150, 175, 200] {
                    zoom.append(&MenuItem::with_id(
                        app,
                        format!("zoom-{percent}"),
                        format!("{percent}%"),
                        true,
                        (percent == 100).then_some("Cmd+0"),
                    )?)?;
                }
                submenu.prepend(&zoom)?;
                submenu.set_text(localized("View", "显示"))?;
            }
            "Window" => submenu.set_text(localized("Window", "窗口"))?,
            "Help" => submenu.set_text(localized("Help", "帮助"))?,
            _ => {}
        }
    }
    Ok(menu)
}
