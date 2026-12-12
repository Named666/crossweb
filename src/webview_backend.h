#ifndef CROSSWEB_WEBVIEW_BACKEND_H
#define CROSSWEB_WEBVIEW_BACKEND_H

#include "../thirdparty/webview-c/webview.h"

BOOL crossweb_is_app_page(struct webview *wv);
HRESULT crossweb_open_bundle(struct webview *wv);

#endif
