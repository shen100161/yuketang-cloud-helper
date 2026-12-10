package cn.yktcloud.helper;

import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.PowerManager;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.io.OutputStream;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

@CapacitorPlugin(name = "YktNative")
public class YktNativePlugin extends Plugin {
    private static final int MAX_BINARY_BYTES = 10 * 1024 * 1024;
    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final Map<String, WebSocket> sockets = new ConcurrentHashMap<>();

    private final OkHttpClient noRedirectClient = new OkHttpClient.Builder()
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(22, TimeUnit.SECONDS)
        .callTimeout(28, TimeUnit.SECONDS)
        .followRedirects(false)
        .followSslRedirects(false)
        .build();

    private final OkHttpClient redirectClient = new OkHttpClient.Builder()
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(22, TimeUnit.SECONDS)
        .callTimeout(28, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .build();

    private final OkHttpClient wsClient = new OkHttpClient.Builder()
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(30, TimeUnit.SECONDS)
        .followRedirects(false)
        .build();

    @PluginMethod
    public void httpRequest(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.trim().isEmpty()) {
            call.reject("Missing url");
            return;
        }
        String method = call.getString("method", "GET").toUpperCase();
        JSObject headersObj = call.getObject("headers", new JSObject());
        String bodyStr = call.getString("body");
        String contentType = call.getString("contentType", "application/json; charset=utf-8");
        boolean returnBase64 = Boolean.TRUE.equals(call.getBoolean("returnBase64", false));
        boolean followRedirects = Boolean.TRUE.equals(call.getBoolean("followRedirects", false));

        executor.execute(() -> {
            try {
                Request.Builder builder = new Request.Builder().url(url);
                Iterator<String> keys = headersObj.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    String v = headersObj.getString(k);
                    if (v != null) {
                        builder.header(k, v);
                    }
                }

                if ("POST".equals(method) || "PUT".equals(method) || "PATCH".equals(method)) {
                    RequestBody reqBody = RequestBody.create(
                        bodyStr != null ? bodyStr : "",
                        MediaType.parse(contentType)
                    );
                    builder.method(method, reqBody);
                } else {
                    builder.method(method, null);
                }

                OkHttpClient client = followRedirects ? redirectClient : noRedirectClient;
                try (Response response = client.newCall(builder.build()).execute()) {
                    JSObject result = new JSObject();
                    result.put("status", response.code());
                    result.put("ok", response.isSuccessful());

                    JSObject respHeaders = new JSObject();
                    for (String name : response.headers().names()) {
                        respHeaders.put(name.toLowerCase(), response.header(name));
                    }
                    result.put("headers", respHeaders);

                    JSArray setCookies = new JSArray();
                    List<String> cookies = response.headers("Set-Cookie");
                    for (String c : cookies) {
                        setCookies.put(c);
                    }
                    result.put("setCookies", setCookies);

                    ResponseBody body = response.body();
                    if (body == null) {
                        result.put("body", "");
                    } else if (returnBase64) {
                        byte[] bytes = body.bytes();
                        if (bytes.length > MAX_BINARY_BYTES) {
                            call.reject("Response exceeds 10MB limit");
                            return;
                        }
                        String mime = body.contentType() != null
                            ? body.contentType().type() + "/" + body.contentType().subtype()
                            : "image/jpeg";
                        result.put("mimeType", mime);
                        result.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP));
                    } else {
                        result.put("body", body.string());
                    }

                    call.resolve(result);
                }
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Native HTTP failed");
            }
        });
    }

    @PluginMethod
    public void wsConnect(PluginCall call) {
        String id = call.getString("id");
        String url = call.getString("url");
        if (id == null || url == null) {
            call.reject("Missing id or url");
            return;
        }
        JSObject headersObj = call.getObject("headers", new JSObject());

        WebSocket existing = sockets.remove(id);
        if (existing != null) {
            existing.close(1000, "replaced");
        }

        Request.Builder builder = new Request.Builder().url(url);
        Iterator<String> keys = headersObj.keys();
        while (keys.hasNext()) {
            String k = keys.next();
            String v = headersObj.getString(k);
            if (v != null) {
                builder.header(k, v);
            }
        }

        WebSocket ws = wsClient.newWebSocket(builder.build(), new WebSocketListener() {
            @Override
            public void onOpen(WebSocket webSocket, Response response) {
                JSObject ev = new JSObject();
                ev.put("id", id);
                notifyListeners("wsOpen", ev);
            }

            @Override
            public void onMessage(WebSocket webSocket, String text) {
                JSObject ev = new JSObject();
                ev.put("id", id);
                ev.put("text", text);
                notifyListeners("wsMessage", ev);
            }

            @Override
            public void onClosing(WebSocket webSocket, int code, String reason) {
                webSocket.close(code, null);
            }

            @Override
            public void onClosed(WebSocket webSocket, int code, String reason) {
                sockets.remove(id);
                JSObject ev = new JSObject();
                ev.put("id", id);
                ev.put("code", code);
                ev.put("reason", reason != null ? reason : "");
                notifyListeners("wsClose", ev);
            }

            @Override
            public void onFailure(WebSocket webSocket, Throwable t, Response response) {
                sockets.remove(id);
                JSObject ev = new JSObject();
                ev.put("id", id);
                ev.put("status", response != null ? response.code() : 0);
                ev.put("message", t.getMessage() != null ? t.getMessage() : "WebSocket failure");
                notifyListeners("wsError", ev);
            }
        });

        sockets.put(id, ws);
        call.resolve();
    }

    @PluginMethod
    public void wsSend(PluginCall call) {
        String id = call.getString("id");
        String text = call.getString("text");
        WebSocket ws = id != null ? sockets.get(id) : null;
        if (ws == null || text == null) {
            call.reject("Socket not connected");
            return;
        }
        boolean ok = ws.send(text);
        JSObject res = new JSObject();
        res.put("ok", ok);
        call.resolve(res);
    }

    @PluginMethod
    public void wsClose(PluginCall call) {
        String id = call.getString("id");
        if (id != null) {
            WebSocket ws = sockets.remove(id);
            if (ws != null) {
                ws.close(1000, "closed");
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void startForegroundMonitor(PluginCall call) {
        Context ctx = getContext();
        Intent intent = new Intent(ctx, MonitorKeepAliveService.class);
        intent.setAction(MonitorKeepAliveService.ACTION_START);
        String title = call.getString("title");
        String text = call.getString("text");
        if (title != null) intent.putExtra(MonitorKeepAliveService.EXTRA_TITLE, title);
        if (text != null) intent.putExtra(MonitorKeepAliveService.EXTRA_TEXT, text);

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ctx.startForegroundService(intent);
            } else {
                ctx.startService(intent);
            }
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage() != null ? e.getMessage() : "Failed to start foreground service");
        }
    }

    @PluginMethod
    public void stopForegroundMonitor(PluginCall call) {
        Context ctx = getContext();
        Intent intent = new Intent(ctx, MonitorKeepAliveService.class);
        intent.setAction(MonitorKeepAliveService.ACTION_STOP);
        try {
            ctx.startService(intent);
        } catch (Exception ignored) {
        }
        call.resolve();
    }

    @PluginMethod
    public void getBackgroundStatus(PluginCall call) {
        Context ctx = getContext();
        boolean ignoring = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            ignoring = pm != null && pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
        }
        JSObject res = new JSObject();
        res.put("ignoringBatteryOptimizations", ignoring);
        res.put("foregroundRunning", MonitorKeepAliveService.isRunning());
        res.put("manufacturer", Build.MANUFACTURER);
        res.put("sdkInt", Build.VERSION.SDK_INT);
        call.resolve(res);
    }

    @PluginMethod
    public void requestBatteryOptimizationExemption(PluginCall call) {
        Context ctx = getContext();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                intent.setData(Uri.parse("package:" + ctx.getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
            }
            call.resolve();
        } catch (Exception e) {
            try {
                Intent fallback = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(fallback);
                call.resolve();
            } catch (Exception ex) {
                call.reject("无法打开电池优化设置页面");
            }
        }
    }

    @PluginMethod
    public void saveImageToGallery(PluginCall call) {
        String base64 = call.getString("base64");
        String filename = call.getString("filename", "ykt_qr_" + System.currentTimeMillis() + ".png");
        if (base64 == null || base64.isEmpty()) {
            call.reject("Missing base64 image");
            return;
        }
        executor.execute(() -> {
            try {
                byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                Context ctx = getContext();
                ContentValues values = new ContentValues();
                values.put(MediaStore.Images.Media.DISPLAY_NAME, filename);
                values.put(MediaStore.Images.Media.MIME_TYPE, "image/png");
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/YuketangHelper");
                }
                Uri uri = ctx.getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                if (uri == null) {
                    throw new IOException("无法写入相册");
                }
                try (OutputStream out = ctx.getContentResolver().openOutputStream(uri)) {
                    if (out == null) throw new IOException("无法打开相册输出流");
                    out.write(bytes);
                }
                JSObject res = new JSObject();
                res.put("uri", uri.toString());
                call.resolve(res);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "保存相册失败");
            }
        });
    }

    @PluginMethod
    public void savePdfToDownloads(PluginCall call) {
        String base64 = call.getString("base64");
        String filename = call.getString("filename", "yuketang_courseware_" + System.currentTimeMillis() + ".pdf");
        if (base64 == null || base64.isEmpty()) {
            call.reject("Missing base64 pdf");
            return;
        }
        executor.execute(() -> {
            try {
                byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                Context ctx = getContext();
                String savedPath;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME, filename);
                    values.put(MediaStore.Downloads.MIME_TYPE, "application/pdf");
                    values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/YuketangHelper");
                    Uri uri = ctx.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) {
                        throw new IOException("无法写入下载目录");
                    }
                    try (OutputStream out = ctx.getContentResolver().openOutputStream(uri)) {
                        if (out == null) throw new IOException("无法打开 PDF 输出流");
                        out.write(bytes);
                    }
                    savedPath = "Download/YuketangHelper/" + filename;
                } else {
                    java.io.File dir = ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                    if (dir == null) dir = ctx.getFilesDir();
                    if (!dir.exists()) dir.mkdirs();
                    java.io.File file = new java.io.File(dir, filename);
                    try (java.io.FileOutputStream fos = new java.io.FileOutputStream(file)) {
                        fos.write(bytes);
                    }
                    savedPath = file.getAbsolutePath();
                }
                JSObject res = new JSObject();
                res.put("path", savedPath);
                call.resolve(res);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "保存 PDF 失败");
            }
        });
    }

    @Override
    protected void handleOnDestroy() {
        for (WebSocket ws : sockets.values()) {
            ws.close(1001, "plugin_destroyed");
        }
        sockets.clear();
        executor.shutdownNow();
        super.handleOnDestroy();
    }
}
