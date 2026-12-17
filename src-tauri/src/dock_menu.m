#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#import <dispatch/dispatch.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static NSMenu *NBSDockMenu;
static uint64_t NBSWatchdogCount;
static NSMutableArray *NBSDockTargets;
static __weak id NBSOriginalDelegate;
static void (*NBSDockRequest)(int32_t);

@interface NBSDockSectionTarget : NSObject
@property(nonatomic) int32_t section;
- (void)openSection:(id)sender;
@end

@implementation NBSDockSectionTarget
- (void)openSection:(id)sender {
    // AppKit's Dock forwards target/action with a nil sender.
    (void)sender;
    if (NBSDockRequest) NBSDockRequest(self.section);
}
@end

static NSMenu *NBSApplicationDockMenu(id delegate, SEL selector, NSApplication *application) {
    (void)delegate; (void)selector; (void)application;
    return NBSDockMenu;
}

static bool NBSDockError(char *error, size_t size, NSString *message) {
    if (error && size) snprintf(error, size, "%s", message.UTF8String);
    return false;
}

void nbs_dock_menu_set_watchdog_count(uint64_t count) {
    // The initial sidecar update can arrive before the Dock menu is installed.
    NBSWatchdogCount = count;
    if (!NBSDockMenu) return;
    NSString *number = count ? @(count).stringValue : nil;
    NSApp.dockTile.badgeLabel = count > 99 ? @"99+" : number;
    for (NSMenuItem *item in NBSDockMenu.itemArray) {
        if ([item.identifier isEqualToString:@"watchdog"]) {
            item.title = number ? [NSString stringWithFormat:@"Watchdog (%@)", number] : @"Watchdog";
            break;
        }
    }
}

bool nbs_dock_menu_install(const char *entries_json, void (*request)(int32_t), char *error, size_t error_size) {
    @autoreleasepool {
        @try {
            if (!NSThread.isMainThread) return NBSDockError(error, error_size, @"Dock menu requires AppKit's main thread");
            if (NBSDockMenu) return true;
            id delegate = NSApp.delegate;
            SEL selector = @selector(applicationDockMenu:);
            if (!delegate || [delegate respondsToSelector:selector]) {
                return NBSDockError(error, error_size, @"Application delegate already provides a Dock menu or is unavailable");
            }
            NSData *data = [[NSString stringWithUTF8String:entries_json] dataUsingEncoding:NSUTF8StringEncoding];
            NSArray *entries = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
            if (![entries isKindOfClass:NSArray.class] || entries.count != 6 || !request) {
                return NBSDockError(error, error_size, @"Invalid Dock menu sections");
            }
            NSMenu *menu = [[NSMenu alloc] initWithTitle:@"NO BULLSHIT RSS"];
            menu.autoenablesItems = NO;
            NSMutableArray *targets = [NSMutableArray array];
            for (NSUInteger index = 0; index < entries.count; index++) {
                NSDictionary *entry = entries[index];
                NBSDockSectionTarget *target = [NBSDockSectionTarget new];
                target.section = (int32_t)index;
                NSMenuItem *item = [[NSMenuItem alloc] initWithTitle:entry[@"label"] action:@selector(openSection:) keyEquivalent:@""];
                item.identifier = entry[@"view"];
                item.target = target;
                item.enabled = YES;
                [targets addObject:target];
                [menu addItem:item];
            }
            // Extend Tao's existing delegate; never replace or swizzle it.
            if (!class_addMethod(object_getClass(delegate), selector, (IMP)NBSApplicationDockMenu, "@@:@")) {
                return NBSDockError(error, error_size, @"Could not register the Dock menu callback");
            }
            NBSDockRequest = request;
            NBSDockTargets = targets;
            NBSDockMenu = menu;
            nbs_dock_menu_set_watchdog_count(NBSWatchdogCount);
            NBSOriginalDelegate = delegate;
            // Refresh AppKit's optional delegate-method cache with the same instance.
            NSApp.delegate = delegate;
            return true;
        } @catch (NSException *exception) {
            return NBSDockError(error, error_size, exception.reason ?: exception.name);
        }
    }
}

void nbs_dock_menu_set_language(bool german) {
    // Preserve each item's route, target and action across language changes.
    NSDictionary *names = @{
        @"digest": german ? @"Überblick" : @"Digest",
        @"rankings": german ? @"Meistgelesen" : @"Most read",
        @"analytics": german ? @"Analysen" : @"Analytics",
        @"settings": german ? @"Einstellungen" : @"Settings"
    };
    for (NSMenuItem *item in NBSDockMenu.itemArray) {
        NSString *title = names[item.identifier];
        if (title) item.title = title;
    }
}

#ifdef NBS_NATIVE_QA
static char *NBSDockJSON(NSDictionary *report) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:report options:0 error:nil];
    NSString *json = data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : @"{\"error\":\"Could not serialize Dock menu\"}";
    return strdup(json.UTF8String);
}

void nbs_dock_menu_qa(const char *view_pointer, void *context, void (*complete)(void *, char *)) {
    NSString *view = view_pointer ? [NSString stringWithUTF8String:view_pointer] : nil;
    // Native actions can create/focus a window. Run outside Tao's locked user event.
    dispatch_async(dispatch_get_main_queue(), ^{
        @autoreleasepool {
            @try {
                id delegate = NSApp.delegate;
                if (![delegate respondsToSelector:@selector(applicationDockMenu:)]) {
                    complete(context, NBSDockJSON(@{ @"error": @"Dock callback is unavailable" })); return;
                }
                NSMenu *menu = [delegate applicationDockMenu:NSApp];
                NSMutableArray *items = [NSMutableArray array];
                NSMutableArray *titles = [NSMutableArray array];
                NSMenuItem *selected = nil;
                for (NSMenuItem *item in menu.itemArray) {
                    [titles addObject:item.title];
                    [items addObject:@{ @"title": item.title, @"view": item.identifier ?: @"",
                        @"enabled": @(item.isEnabled), @"hasTarget": @(item.target != nil), @"hasAction": @(item.action != NULL) }];
                    if (view && [item.identifier isEqualToString:view]) selected = item;
                }
                if (view && !selected) {
                    complete(context, NBSDockJSON(@{ @"error": @"Unknown Dock section" })); return;
                }
                BOOL performed = selected ? [NSApp sendAction:selected.action to:selected.target from:nil] : NO;
                complete(context, NBSDockJSON(@{ @"titles": titles, @"items": items,
                    @"badge": NSApp.dockTile.badgeLabel ?: @"",
                    @"delegatePreserved": @(delegate == NBSOriginalDelegate), @"selected": view ?: (id)NSNull.null,
                    @"performed": @(performed), @"appHidden": @(NSApp.isHidden) }));
            } @catch (NSException *exception) {
                complete(context, NBSDockJSON(@{ @"error": exception.reason ?: exception.name }));
            }
        }
    });
}
void nbs_dock_menu_qa_free(char *report) { free(report); }
#endif
