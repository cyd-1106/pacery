#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>
#include <stdint.h>

static EventHandlerRef handler;
static void (*pressed_callback)(uint32_t);

static OSStatus pressed(EventHandlerCallRef next, EventRef event, void *context) {
    (void)next;
    (void)context;
    EventHotKeyID id;
    OSStatus status = GetEventParameter(event, kEventParamDirectObject, typeEventHotKeyID,
        NULL, sizeof(id), NULL, &id);
    if (status != noErr || id.signature != 0x50616365) {
        return eventNotHandledErr;
    }
    pressed_callback(id.id);
    return noErr;
}

uintptr_t pacery_register_hotkey(uint8_t key, uint32_t modifiers, uint32_t id,
    void (*on_pressed)(uint32_t)) {
    static const UInt32 letters[] = {
        kVK_ANSI_A, kVK_ANSI_B, kVK_ANSI_C, kVK_ANSI_D, kVK_ANSI_E, kVK_ANSI_F,
        kVK_ANSI_G, kVK_ANSI_H, kVK_ANSI_I, kVK_ANSI_J, kVK_ANSI_K, kVK_ANSI_L,
        kVK_ANSI_M, kVK_ANSI_N, kVK_ANSI_O, kVK_ANSI_P, kVK_ANSI_Q, kVK_ANSI_R,
        kVK_ANSI_S, kVK_ANSI_T, kVK_ANSI_U, kVK_ANSI_V, kVK_ANSI_W, kVK_ANSI_X,
        kVK_ANSI_Y, kVK_ANSI_Z
    };
    static const UInt32 digits[] = {
        kVK_ANSI_0, kVK_ANSI_1, kVK_ANSI_2, kVK_ANSI_3, kVK_ANSI_4,
        kVK_ANSI_5, kVK_ANSI_6, kVK_ANSI_7, kVK_ANSI_8, kVK_ANSI_9
    };
    static const UInt32 functions[] = {
        kVK_F1, kVK_F2, kVK_F3, kVK_F4, kVK_F5, kVK_F6,
        kVK_F7, kVK_F8, kVK_F9, kVK_F10, kVK_F11, kVK_F12
    };
    UInt32 code;
    if (key >= 'A' && key <= 'Z') {
        code = letters[key - 'A'];
    } else if (key >= '0' && key <= '9') {
        code = digits[key - '0'];
    } else if (key >= 1 && key <= sizeof(functions) / sizeof(functions[0])) {
        code = functions[key - 1];
    } else if (key == ' ') {
        code = kVK_Space;
    } else {
        return 0;
    }
    if (handler == NULL) {
        const EventTypeSpec event = { kEventClassKeyboard, kEventHotKeyPressed };
        if (InstallEventHandler(GetApplicationEventTarget(), pressed, 1, &event,
            NULL, &handler) != noErr) {
            return 0;
        }
        pressed_callback = on_pressed;
    }
    UInt32 flags = (modifiers & 1 ? controlKey : 0) | (modifiers & 2 ? optionKey : 0)
        | (modifiers & 4 ? cmdKey : 0) | (modifiers & 8 ? shiftKey : 0);
    EventHotKeyID identifier = { 0x50616365, id };
    EventHotKeyRef reference = NULL;
    if (RegisterEventHotKey(code, flags, identifier, GetApplicationEventTarget(),
        kEventHotKeyExclusive, &reference) != noErr) {
        return 0;
    }
    return (uintptr_t)reference;
}

int32_t pacery_unregister_hotkey(uintptr_t reference) {
    return UnregisterEventHotKey((EventHotKeyRef)reference);
}


void pacery_focus_entry_on_activation(void *reference) {
    // Activation can restore the workspace as the key window after Quick Entry
    // is ordered front. Finish the handoff after AppKit has activated the app.
    if (NSApp.active) {
        return;
    }
    static id observer;
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    if (observer != nil) {
        [center removeObserver:observer];
    }
    __weak NSWindow *entry = (__bridge NSWindow *)reference;
    observer = [center addObserverForName:NSApplicationDidBecomeActiveNotification
        object:NSApp queue:nil usingBlock:^(NSNotification *notification) {
            (void)notification;
            [NSNotificationCenter.defaultCenter removeObserver:observer];
            observer = nil;
            dispatch_async(dispatch_get_main_queue(), ^{
                NSWindow *window = entry;
                if (window.visible && NSApp.active) {
                    [window makeKeyAndOrderFront:nil];
                }
            });
        }];
}

bool pacery_prefers_chinese(void) {
    NSString *language = NSLocale.preferredLanguages.firstObject.lowercaseString;
    return [language isEqualToString:@"zh"] || [language hasPrefix:@"zh-"];
}

void pacery_restore_workspace_frame(void *reference, const char *identifier) {
    NSWindow *window = (__bridge NSWindow *)reference;
    NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
    NSString *key = [NSString stringWithFormat:@"%s.workspace.frame", identifier];
    NSString *saved = [defaults stringForKey:key];
    if (saved != nil) {
        NSRect frame = NSRectFromString(saved);
        NSScreen *target = NSScreen.mainScreen;
        CGFloat greatestOverlap = 0;
        for (NSScreen *screen in NSScreen.screens) {
            NSRect intersection = NSIntersectionRect(frame, screen.frame);
            CGFloat overlap = intersection.size.width * intersection.size.height;
            if (overlap > greatestOverlap) {
                target = screen;
                greatestOverlap = overlap;
            }
        }
        if (target != nil && !NSIsEmptyRect(frame)) {
            NSRect available = target.visibleFrame;
            frame.size.width = MAX(window.minSize.width, MIN(frame.size.width, available.size.width));
            frame.size.height = MAX(window.minSize.height, MIN(frame.size.height, available.size.height));
            frame.origin.x = MAX(NSMinX(available), MIN(NSMinX(frame), NSMaxX(available) - NSWidth(frame)));
            frame.origin.y = MAX(NSMinY(available), MIN(NSMinY(frame), NSMaxY(available) - NSHeight(frame)));
            [window setFrame:frame display:NO];
        }
    }

    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    __weak NSWindow *workspace = window;
    __block BOOL fullscreenTransition = NO;
    void (^saveFrame)(NSNotification *) = ^(NSNotification *notification) {
        (void)notification;
        NSWindow *current = workspace;
        if (current != nil && !fullscreenTransition && !current.miniaturized
            && !(current.styleMask & NSWindowStyleMaskFullScreen)) {
            [defaults setObject:NSStringFromRect(current.frame) forKey:key];
        }
    };
    [center addObserverForName:NSWindowDidMoveNotification object:window queue:nil usingBlock:saveFrame];
    [center addObserverForName:NSWindowDidResizeNotification object:window queue:nil usingBlock:saveFrame];
    NSArray<NSNotificationName> *start = @[NSWindowWillEnterFullScreenNotification, NSWindowWillExitFullScreenNotification];
    for (NSNotificationName name in start) {
        [center addObserverForName:name object:window queue:nil usingBlock:^(NSNotification *notification) {
            (void)notification;
            fullscreenTransition = YES;
        }];
    }
    NSArray<NSNotificationName> *end = @[NSWindowDidEnterFullScreenNotification, NSWindowDidExitFullScreenNotification];
    for (NSNotificationName name in end) {
        [center addObserverForName:name object:window queue:nil usingBlock:^(NSNotification *notification) {
            fullscreenTransition = NO;
            saveFrame(notification);
        }];
    }
}

void pacery_configure_entry_window(void *reference) {
    NSWindow *window = (__bridge NSWindow *)reference;
    window.collectionBehavior |= NSWindowCollectionBehaviorMoveToActiveSpace
        | NSWindowCollectionBehaviorFullScreenAuxiliary;
    if (@available(macOS 13.0, *)) {
        window.collectionBehavior |= NSWindowCollectionBehaviorCanJoinAllApplications;
    }
}

void pacery_resize_entry_window(void *reference, double height) {
    NSWindow *window = (__bridge NSWindow *)reference;
    NSRect frame = window.frame;
    NSRect content = [window contentRectForFrameRect:frame];
    content.size.height = height;
    CGFloat frameHeight = NSHeight([window frameRectForContentRect:content]);
    NSRect available = (window.screen ?: NSScreen.mainScreen).visibleFrame;
    CGFloat top = NSMaxY(frame);
    if (!NSIsEmptyRect(available)) {
        frameHeight = MIN(frameHeight, NSHeight(available));
        top = MAX(NSMinY(available) + frameHeight, MIN(top, NSMaxY(available)));
    }
    frame.origin.y = top - frameHeight;
    frame.size.height = frameHeight;
    [window setFrame:frame display:window.visible];
}

void pacery_show_storage_error(void) {
    bool chinese = pacery_prefers_chinese();
    NSAlert *alert = [[NSAlert alloc] init];
    alert.alertStyle = NSAlertStyleCritical;
    alert.messageText = chinese ? @"无法打开 Pacery 资料库" : @"Pacery couldn’t open its workspace";
    alert.informativeText = chinese
        ? @"请检查可用磁盘空间及资料库目录的权限。升级失败时，请保留原资料库及其升级前副本。"
        : @"Check available disk space and access to the workspace folder. If an upgrade failed, keep the original database and its pre-upgrade copy.";
    [alert addButtonWithTitle:chinese ? @"退出 Pacery" : @"Quit Pacery"];
    [alert runModal];
}
