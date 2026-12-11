#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#include <math.h>
#include <stdbool.h>
#include <stdio.h>

static bool NBSArticleViewerError(char *error, size_t error_size, NSString *message) {
    if (error && error_size) snprintf(error, error_size, "%s", message.UTF8String);
    return false;
}

bool nbs_article_viewer_set_bounds(void *main_pointer, void *article_pointer,
                                   double x, double y, double width, double height,
                                   char *error, size_t error_size) {
    @autoreleasepool {
        @try {
            if (!NSThread.isMainThread) {
                return NBSArticleViewerError(error, error_size, @"Article bounds must be set on AppKit's main thread");
            }
            WKWebView *main = (__bridge WKWebView *)main_pointer;
            WKWebView *article = (__bridge WKWebView *)article_pointer;
            if (![main isKindOfClass:WKWebView.class] || ![article isKindOfClass:WKWebView.class]
                || !main.window || main.window != article.window || !article.superview) {
                return NBSArticleViewerError(error, error_size, @"Article and main webviews must share an attached window");
            }
            if (!isfinite(x) || !isfinite(y) || !isfinite(width) || !isfinite(height)
                || x < 0 || y < 0 || width <= 0 || height <= 0) {
                return NBSArticleViewerError(error, error_size, @"Invalid article viewport bounds");
            }
            // The main WKWebView's default DOM viewport starts inside its safe
            // area. Client rectangles are relative to that viewport, whereas
            // sibling NSView frames use their native parent's coordinates.
            NSEdgeInsets safe = main.safeAreaInsets;
            NSRect bounds = main.bounds;
            CGFloat left = NSMinX(bounds) + safe.left + x;
            CGFloat top = main.isFlipped ? NSMinY(bounds) + safe.top + y
                                         : NSMaxY(bounds) - safe.top - y - height;
            NSRect local = NSMakeRect(left, top, width, height);
            NSRect frame = [article.superview convertRect:local fromView:main];
            if (!isfinite(frame.origin.x) || !isfinite(frame.origin.y)
                || !isfinite(frame.size.width) || !isfinite(frame.size.height)
                || frame.size.width <= 0 || frame.size.height <= 0) {
                return NBSArticleViewerError(error, error_size, @"Could not convert article viewport bounds");
            }
            // Align edges in the parent's backing scale. Fractional WK frames
            // can otherwise floor origin and size independently when painted.
            frame = [article.superview backingAlignedRect:frame options:NSAlignAllEdgesNearest];
            // As in Wry's bounds setter, update the frame without forcing a
            // display pass from inside Tauri's native-view callback.
            [article setFrame:frame];
            return true;
        } @catch (NSException *exception) {
            return NBSArticleViewerError(error, error_size, exception.reason ?: exception.name);
        }
    }
}
