/* Standalone isolated stock WebKitGTK range diagnostic. No Desktop or CLI build. */
#include <gtk/gtk.h>
#include <webkit2/webkit2.h>
#include <jsc/jsc.h>
#include <stdio.h>
#include <string.h>

static unsigned polls;
static int rc=1;
static gboolean finished=FALSE;
static WebKitWebView *view;
static void fail(const char *reason) {
    if(finished) return;
    finished=TRUE;
    printf("{\"status\":\"blocked\",\"reason\":\"%s\",\"engine\":\"%u.%u.%u\"}\n",reason,webkit_get_major_version(),webkit_get_minor_version(),webkit_get_micro_version());
    fflush(stdout); gtk_main_quit();
}
static gboolean poll(gpointer unused);
static void evaluated(GObject *object,GAsyncResult *result,gpointer unused) {
    GError *error=NULL; JSCValue *value=webkit_web_view_evaluate_javascript_finish(WEBKIT_WEB_VIEW(object),result,&error);
    if(error || !value) { if(error)g_error_free(error); fail("evaluate"); return; }
    gchar *text=jsc_value_to_string(value);g_object_unref(value);
    if(text && *text) {
        if(strlen(text)>160000 || text[0]!='{') {g_free(text);fail("receipt-shape");return;}
        if(!finished){finished=TRUE;rc=0;printf("{\"engineActual\":\"%u.%u.%u\",\"receipt\":%s}\n",webkit_get_major_version(),webkit_get_minor_version(),webkit_get_micro_version(),text);fflush(stdout);gtk_main_quit();}
        g_free(text); return;
    }
    g_free(text); if(!finished)g_timeout_add(80,poll,NULL);
}
static gboolean poll(gpointer unused) {
    if(finished)return G_SOURCE_REMOVE;
    if(++polls>100){fail("javascript-timeout");return G_SOURCE_REMOVE;}
    webkit_web_view_evaluate_javascript(view,"window.__range615JSON || ''",-1,NULL,NULL,NULL,evaluated,NULL);
    return G_SOURCE_REMOVE;
}
static void loaded(WebKitWebView *web,WebKitLoadEvent event,gpointer unused) { if(event==WEBKIT_LOAD_FINISHED && !finished && polls==0)g_timeout_add(100,poll,NULL); }
static gboolean load_failed(WebKitWebView *web,WebKitLoadEvent event,const gchar *uri,GError *error,gpointer unused){fail("document-load");return TRUE;}
static gboolean deadline(gpointer unused){fail("window-timeout");return G_SOURCE_REMOVE;}
int main(int argc,char **argv){
    if(argc!=2)return 2;
    if(webkit_get_major_version()!=2 || webkit_get_minor_version()!=52 || webkit_get_micro_version()!=6){
        printf("{\"status\":\"blocked\",\"reason\":\"engine-version\",\"engine\":\"%u.%u.%u\"}\n",webkit_get_major_version(),webkit_get_minor_version(),webkit_get_micro_version());return 2;
    }
    if(!gtk_init_check(&argc,&argv)){puts("{\"status\":\"blocked\",\"reason\":\"gtk-display\"}");return 2;}
    gchar *uri=g_filename_to_uri(argv[1],NULL,NULL); if(!uri){puts("{\"status\":\"blocked\",\"reason\":\"document-uri\"}");return 2;}
    GtkWidget *window=gtk_window_new(GTK_WINDOW_TOPLEVEL);gtk_window_set_default_size(GTK_WINDOW(window),1400,940);
    WebKitWebContext *context=webkit_web_context_new_ephemeral();view=WEBKIT_WEB_VIEW(webkit_web_view_new_with_context(context));g_object_unref(context);
    gtk_container_add(GTK_CONTAINER(window),GTK_WIDGET(view));g_signal_connect(view,"load-changed",G_CALLBACK(loaded),NULL);g_signal_connect(view,"load-failed",G_CALLBACK(load_failed),NULL);
    gtk_widget_show_all(window);gtk_window_present(GTK_WINDOW(window));gtk_widget_grab_focus(GTK_WIDGET(view));if(gtk_widget_get_window(window))gdk_window_focus(gtk_widget_get_window(window),GDK_CURRENT_TIME);g_timeout_add_seconds(20,deadline,NULL);webkit_web_view_load_uri(view,uri);g_free(uri);
    gtk_main();gtk_widget_destroy(window);return rc;
}
