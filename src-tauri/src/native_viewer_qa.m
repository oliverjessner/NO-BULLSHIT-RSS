#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <dispatch/dispatch.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>

// Only linked by the debug native-viewer-qa feature. All coordinates come from
// this application's own NSViews; no screen capture or global UI API is used.
static NSDictionary *NBSRect(NSRect rect) {
    return @{ @"x": @(rect.origin.x), @"y": @(rect.origin.y),
              @"width": @(rect.size.width), @"height": @(rect.size.height) };
}

static NSDictionary *NBSInsets(NSEdgeInsets insets) {
    return @{ @"top": @(insets.top), @"left": @(insets.left),
              @"bottom": @(insets.bottom), @"right": @(insets.right) };
}

// AppKit views may use bottom-left coordinates. Reports used against DOM
// rectangles and PNG pixels always use a top-left origin in the target view.
static NSDictionary *NBSInView(NSView *view, NSView *target) {
    if (!view || !target) return nil;
    NSRect rect = [target convertRect:view.bounds fromView:view];
    NSRect bounds = target.bounds;
    CGFloat y = target.isFlipped ? NSMinY(rect) - NSMinY(bounds) : NSMaxY(bounds) - NSMaxY(rect);
    return NBSRect(NSMakeRect(NSMinX(rect) - NSMinX(bounds), y, NSWidth(rect), NSHeight(rect)));
}

static NSDictionary *NBSView(NSView *view) {
    if (!view) return nil;
    return @{ @"className": NSStringFromClass(view.class),
              @"frame": NBSRect(view.frame), @"bounds": NBSRect(view.bounds),
              @"flipped": @(view.isFlipped), @"hidden": @(view.isHiddenOrHasHiddenAncestor),
              @"selfHidden": @(view.isHidden), @"visibleRect": NBSRect(view.visibleRect),
              @"safeAreaInsets": NBSInsets(view.safeAreaInsets),
              @"superviewClass": view.superview ? NSStringFromClass(view.superview.class) : NSNull.null };
}

static void NBSCollectScrollViews(NSView *view, NSView *root, NSMutableArray *result, NSUInteger depth) {
    if (!view || depth > 32 || result.count >= 64) return;
    if ([view isKindOfClass:NSScrollView.class]) {
        NSScrollView *scroll = (NSScrollView *)view;
        NSView *document = scroll.documentView;
        [result addObject:@{
            @"className": NSStringFromClass(scroll.class),
            @"frame": NBSRect(scroll.frame), @"bounds": NBSRect(scroll.bounds),
            @"flipped": @(scroll.isFlipped), @"contentInsets": NBSInsets(scroll.contentInsets),
            @"scrollerInsets": NBSInsets(scroll.scrollerInsets),
            @"automaticallyAdjustsContentInsets": @(scroll.automaticallyAdjustsContentInsets),
            @"contentViewBounds": NBSRect(scroll.contentView.bounds),
            @"documentVisibleRect": NBSRect(scroll.documentVisibleRect),
            @"contentViewInView": NBSInView(scroll.contentView, root) ?: NSNull.null,
            @"documentViewInView": NBSInView(document, root) ?: NSNull.null,
            @"documentViewFrame": document ? NBSRect(document.frame) : NSNull.null,
            @"documentViewBounds": document ? NBSRect(document.bounds) : NSNull.null,
            @"documentViewClass": document ? NSStringFromClass(document.class) : NSNull.null
        }];
    }
    for (NSView *child in view.subviews) NBSCollectScrollViews(child, root, result, depth + 1);
}

static NSArray *NBSParents(NSView *view) {
    NSMutableArray *parents = [NSMutableArray array];
    for (NSView *parent = view.superview; parent && parents.count < 12; parent = parent.superview) {
        [parents addObject:NBSView(parent)];
    }
    return parents;
}

static char *NBSJSON(NSDictionary *value) {
    NSError *error = nil;
    NSData *data = [NSJSONSerialization dataWithJSONObject:value options:0 error:&error];
    NSString *json = data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]
                          : @"{\"error\":\"Could not serialize native viewer geometry\"}";
    return strdup(json.UTF8String);
}

char *nbs_native_viewer_qa_inspect(void *main_pointer, void *article_pointer, const char *png_path) {
    @autoreleasepool {
        @try {
            fprintf(stderr, "NBS_NATIVE_QA_INSPECT objc_enter main_thread=%d snapshot=%d\n", NSThread.isMainThread, png_path != NULL);
            fflush(stderr);
            if (!NSThread.isMainThread) return NBSJSON(@{ @"error": @"Native viewer QA must run on AppKit's main thread" });
            WKWebView *main = (__bridge WKWebView *)main_pointer;
            WKWebView *article = (__bridge WKWebView *)article_pointer;
            if (![main isKindOfClass:WKWebView.class] || !main.window) {
                return NBSJSON(@{ @"error": @"Main WKWebView is not attached to a native window" });
            }
            if (article && ![article isKindOfClass:WKWebView.class]) {
                return NBSJSON(@{ @"error": @"Article pointer is not a WKWebView" });
            }
            NSWindow *window = main.window;
            NSView *content = window.contentView;
            fprintf(stderr, "NBS_NATIVE_QA_INSPECT collect_scroll_views\n");
            fflush(stderr);
            NSMutableArray *mainScrollViews = [NSMutableArray array];
            NSMutableArray *articleScrollViews = [NSMutableArray array];
            NBSCollectScrollViews(main, main, mainScrollViews, 0);
            NBSCollectScrollViews(article, article, articleScrollViews, 0);
            fprintf(stderr, "NBS_NATIVE_QA_INSPECT collected main=%lu article=%lu\n", (unsigned long)mainScrollViews.count, (unsigned long)articleScrollViews.count);
            fflush(stderr);
            NSRect contentWindow = [content convertRect:content.bounds toView:nil];
            NSMutableDictionary *report = [@{
                @"main": NBSView(main), @"article": NBSView(article) ?: NSNull.null,
                @"content": NBSView(content), @"mainInContent": NBSInView(main, content),
                @"articleInContent": NBSInView(article, content) ?: NSNull.null,
                @"articleInMain": NBSInView(article, main) ?: NSNull.null,
                @"articleInParent": article ? NBSRect(article.frame) : NSNull.null,
                @"mainParents": NBSParents(main), @"articleParents": article ? NBSParents(article) : @[],
                @"mainScrollViews": mainScrollViews, @"articleScrollViews": articleScrollViews,
                @"window": @{
                    @"frame": NBSRect(window.frame), @"contentLayoutRect": NBSRect(window.contentLayoutRect),
                    @"backingScaleFactor": @(window.backingScaleFactor),
                    @"contentInScreen": NBSRect([window convertRectToScreen:contentWindow]),
                    @"screenFrame": window.screen ? NBSRect(window.screen.frame) : NSNull.null,
                    @"visible": @(window.isVisible), @"miniaturized": @(window.isMiniaturized), @"appHidden": @(NSApp.isHidden),
                    @"occlusionState": @(window.occlusionState)
                },
                @"screenshotPath": NSNull.null, @"snapshot": NSNull.null, @"snapshotError": NSNull.null
            } mutableCopy];
            fprintf(stderr, "NBS_NATIVE_QA_INSPECT geometry_ready\n");
            fflush(stderr);
            if (png_path) {
                NSString *path = [NSString stringWithUTF8String:png_path];
                NSString *geometryPath = [[path stringByDeletingPathExtension] stringByAppendingPathExtension:@"geometry.json"];
                report[@"geometryPath"] = geometryPath;
                NSError *geometryError = nil;
                NSData *geometry = [NSJSONSerialization dataWithJSONObject:report options:NSJSONWritingPrettyPrinted error:&geometryError];
                BOOL saved = geometry && [geometry writeToFile:geometryPath options:NSDataWritingAtomic error:&geometryError];
                fprintf(stderr, "NBS_NATIVE_QA_INSPECT geometry_sidecar saved=%d path=%s error=%s\n", saved,
                        geometryPath.UTF8String, geometryError ? geometryError.description.UTF8String : "none");
                fflush(stderr);
                fprintf(stderr, "NBS_NATIVE_QA_INSPECT layout_begin\n");
                fflush(stderr);
                [content layoutSubtreeIfNeeded];
                fprintf(stderr, "NBS_NATIVE_QA_INSPECT layout_end display_begin\n");
                fflush(stderr);
                [window displayIfNeeded];
                fprintf(stderr, "NBS_NATIVE_QA_INSPECT display_end bitmap_begin\n");
                fflush(stderr);
                NSBitmapImageRep *bitmap = [content bitmapImageRepForCachingDisplayInRect:content.bounds];
                fprintf(stderr, "NBS_NATIVE_QA_INSPECT bitmap_end available=%d\n", bitmap != nil);
                fflush(stderr);
                if (!bitmap) {
                    report[@"snapshotError"] = @"NSView did not provide a caching bitmap";
                } else {
                    fprintf(stderr, "NBS_NATIVE_QA_INSPECT cache_display_begin\n");
                    fflush(stderr);
                    [content cacheDisplayInRect:content.bounds toBitmapImageRep:bitmap];
                    fprintf(stderr, "NBS_NATIVE_QA_INSPECT cache_display_end\n");
                    fflush(stderr);
                    NSData *png = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
                    NSError *error = nil;
                    if (!png || ![png writeToFile:path options:NSDataWritingAtomic error:&error]) {
                        report[@"snapshotError"] = error.localizedDescription ?: @"Could not encode native content-view bitmap";
                    } else {
                        report[@"screenshotPath"] = path;
                        report[@"snapshot"] = @{
                            @"path": path, @"pixelsWide": @(bitmap.pixelsWide), @"pixelsHigh": @(bitmap.pixelsHigh),
                            @"scaleX": @(bitmap.pixelsWide / NSWidth(content.bounds)),
                            @"scaleY": @(bitmap.pixelsHigh / NSHeight(content.bounds)),
                            @"contentBounds": NBSRect(content.bounds)
                        };
                    }
                }
            }
            fprintf(stderr, "NBS_NATIVE_QA_INSPECT returning_geometry\n");
            fflush(stderr);
            return NBSJSON(report);
        } @catch (NSException *exception) {
            fprintf(stderr, "NBS_NATIVE_QA_INSPECT exception=%s\n", exception.description.UTF8String);
            fflush(stderr);
            return NBSJSON(@{ @"error": exception.reason ?: exception.name });
        }
    }
}

void nbs_native_viewer_qa_free(char *value) { free(value); }

void nbs_native_viewer_qa_inspect_async(void *main_pointer, void *article_pointer, const char *png_path,
                                      void *context, void (*completion)(void *, char *)) {
    @autoreleasepool {
        // Retain these objects until the queued block completes. AppKit drawing
        // must run after Tauri's with_webview user-event handler releases its
        // Tao lock; cacheDisplay can synchronously re-enter the redraw handler.
        WKWebView *main = (__bridge WKWebView *)main_pointer;
        WKWebView *article = (__bridge WKWebView *)article_pointer;
        NSString *path = png_path ? [NSString stringWithUTF8String:png_path] : nil;
        fprintf(stderr, "NBS_NATIVE_QA_INSPECT gcd_dispatch\n");
        fflush(stderr);
        dispatch_async(dispatch_get_main_queue(), ^{
            fprintf(stderr, "NBS_NATIVE_QA_INSPECT gcd_callback\n");
            fflush(stderr);
            char *report = nbs_native_viewer_qa_inspect((__bridge void *)main, (__bridge void *)article,
                                                       path ? path.UTF8String : NULL);
            completion(context, report);
        });
    }
}

void nbs_native_viewer_qa_evaluate(void *view_pointer, const char *script_pointer) {
    @autoreleasepool {
        @try {
            if (!NSThread.isMainThread) {
                fprintf(stderr, "NBS_NATIVE_QA_BOOTSTRAP error: evaluation is not on AppKit's main thread\n");
                fflush(stderr);
                return;
            }
            WKWebView *view = (__bridge WKWebView *)view_pointer;
            NSString *script = script_pointer ? [NSString stringWithUTF8String:script_pointer] : nil;
            if (![view isKindOfClass:WKWebView.class] || !script) {
                fprintf(stderr, "NBS_NATIVE_QA_BOOTSTRAP error: invalid WKWebView or UTF-8 script\n");
                fflush(stderr);
                return;
            }
            NSString *url = view.URL.absoluteString ?: @"about:blank";
            fprintf(stderr, "NBS_NATIVE_QA_BOOTSTRAP evaluating url=%s loading=%d characters=%lu\n",
                    url.UTF8String, view.isLoading, (unsigned long)script.length);
            fflush(stderr);
            // The async fixture owns its completion/reporting. Its Promise is
            // intentionally not returned through WebKit's value bridge.
            NSString *source = [script stringByAppendingString:@"\n;void 0;"];
            [view evaluateJavaScript:source completionHandler:^(id result, NSError *error) {
                (void)result;
                if (error) {
                    fprintf(stderr, "NBS_NATIVE_QA_BOOTSTRAP error url=%s detail=%s\n",
                            url.UTF8String, error.description.UTF8String);
                } else {
                    fprintf(stderr, "NBS_NATIVE_QA_BOOTSTRAP evaluated url=%s\n", url.UTF8String);
                }
                fflush(stderr);
            }];
        } @catch (NSException *exception) {
            fprintf(stderr, "NBS_NATIVE_QA_BOOTSTRAP exception=%s\n", exception.description.UTF8String);
            fflush(stderr);
        }
    }
}
