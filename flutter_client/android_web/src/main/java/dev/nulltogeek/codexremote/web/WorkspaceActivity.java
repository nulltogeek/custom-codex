package dev.nulltogeek.codexremote.web;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;
import android.view.Gravity;
import android.widget.Toast;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.core.content.FileProvider;
import dev.nulltogeek.codexremote.config.ServerOrigin;

import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.concurrent.TimeUnit;

public class WorkspaceActivity extends Activity {
    private static final ServerOrigin SERVER = ServerOrigin.parse(BuildConfig.CODEX_SERVER_ORIGIN);
    private static final String WORKSPACE = SERVER.value() + "/";
    private static final int PICK_FILES = 10;
    private static final int CAPTURE_PHOTO = 12;
    private static final int CAPTURE_GRANTS =
            Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
    protected FrameLayout frame;
    protected WebView web;
    protected WebApkUpdater updater;
    private WorkspaceFiles files;
    private ValueCallback<Uri[]> pendingFiles;
    private File captureFile;
    private Uri captureUri;

    @SuppressLint("SetJavaScriptEnabled")
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        frame = new FrameLayout(this);
        frame.setFitsSystemWindows(true);
        frame.setBackgroundColor(0xff101416);
        setContentView(frame);
        updater = new WebApkUpdater(this, state);
        web = new WebView(this);
        files = new WorkspaceFiles(this, web, state);
        web.getSettings().setUserAgentString(web.getSettings().getUserAgentString()
                + " CustomCodexWeb/" + updater.getVersion() + " CustomCodexCamera/1 CustomCodexFiles/1 CustomCodexDownload/1");
        web.setBackgroundColor(0xff101416);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                boolean trusted = trustedOrigin(uri);
                if (trusted && "/mobile/file-action".equals(uri.getPath()) && request.isForMainFrame()) {
                    startFileAction(uri.getQueryParameter("id"));
                    return true;
                }
                if (trusted && "/mobile/check-update".equals(uri.getPath()) && request.isForMainFrame()) {
                    updater.check(true);
                    return true;
                }
                if (trusted && allowNavigation(uri)) return false;
                if (request.isForMainFrame() && request.hasGesture() && "https".equals(uri.getScheme())) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); }
                    catch (ActivityNotFoundException ignored) { }
                }
                return true;
            }
            @Override public void onPageFinished(WebView view, String url) { pageReady(url); }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return workspaceResource(request);
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError error) {
                if (req.isForMainFrame()) showConnectionError();
            }
            @Override public void onReceivedHttpError(WebView view, WebResourceRequest req, WebResourceResponse response) {
                if (req.isForMainFrame() && response.getStatusCode() >= 400) showConnectionError();
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (pendingFiles != null || view.getUrl() == null || !trustedOrigin(Uri.parse(view.getUrl()))) {
                    callback.onReceiveValue(null);
                } else {
                    pendingFiles = callback;
                    String[] types = params.getAcceptTypes();
                    boolean images = types.length == 1 && "image/*".equals(types[0]);
                    if (images && params.isCaptureEnabled()) openCamera();
                    else openPicker(images, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                }
                return true;
            }
        });
        startWorkspace();
    }

    protected void pageReady(String url) { }
    protected final void startFileAction(String id) { files.start(id); }
    protected final String configuredServerOrigin() { return SERVER.value(); }
    protected final String configuredSessionDocument(String html) { return SERVER.sessionDocument(html); }
    protected boolean allowNavigation(Uri uri) { return true; }
    protected WebResourceResponse workspaceResource(WebResourceRequest request) { return null; }

    protected void chooseFiles(String source, ValueCallback<Uri[]> callback) {
        if (pendingFiles != null) { callback.onReceiveValue(null); return; }
        pendingFiles = callback;
        if ("camera".equals(source)) openCamera();
        else openPicker("gallery".equals(source), true);
    }

    protected void startWorkspace() {
        // The Flutter loader uses nullish assignment. Older Android 11 WebViews
        // fail before Flutter can render its sign-in screen.
        web.evaluateJavascript("(function(){try{new Function('var a; a ??= 1');return true;}catch(e){return false;}})()",
                supported -> {
                    if (isFinishing() || isDestroyed()) return;
                    if ("true".equals(supported)) openWorkspace();
                    else showMessage(R.string.update_webview, R.string.open_browser, () -> {
                        try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(WORKSPACE))); }
                        catch (ActivityNotFoundException unavailable) {
                            Toast.makeText(this, R.string.no_browser, Toast.LENGTH_LONG).show();
                        }
                    });
                });
    }

    static boolean trustedOrigin(Uri uri) {
        return uri != null && SERVER.matches(uri.toString());
    }

    private void openPicker(boolean images, boolean multiple) {
        if (images && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            Intent photos = new Intent(MediaStore.ACTION_PICK_IMAGES).setType("image/*");
            if (multiple) photos.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, MediaStore.getPickImagesMaxLimit());
            try {
                startActivityForResult(photos, PICK_FILES);
                return;
            } catch (ActivityNotFoundException unavailable) {
                // Android builds without the photo picker can use image providers.
            }
        }
        Intent picker = new Intent(images ? Intent.ACTION_GET_CONTENT : Intent.ACTION_OPEN_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE).setType(images ? "image/*" : "*/*")
                .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
        try { startActivityForResult(picker, PICK_FILES); }
        catch (ActivityNotFoundException unavailable) {
            Toast.makeText(this, R.string.picker_unavailable, Toast.LENGTH_LONG).show();
            finishPicker(null);
        }
    }

    private void openCamera() {
        File directory = new File(getCacheDir(), "captured-photos");
        try {
            if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException();
            File[] previous = directory.listFiles();
            long staleBefore = System.currentTimeMillis() - TimeUnit.HOURS.toMillis(1);
            if (previous != null) for (File file : previous) {
                if (file.lastModified() < staleBefore) file.delete();
            }
            captureFile = File.createTempFile("Photo-", ".jpg", directory);
            captureUri = FileProvider.getUriForFile(this, getPackageName() + ".apkprovider", captureFile);
            Intent camera = new Intent(MediaStore.ACTION_IMAGE_CAPTURE)
                    .putExtra(MediaStore.EXTRA_OUTPUT, captureUri)
                    .addFlags(CAPTURE_GRANTS);
            camera.setClipData(ClipData.newRawUri("Photo", captureUri));
            startActivityForResult(camera, CAPTURE_PHOTO);
        } catch (ActivityNotFoundException | IOException | SecurityException unavailable) {
            Toast.makeText(this, R.string.camera_unavailable, Toast.LENGTH_LONG).show();
            finishCapture(false);
        }
    }

    private void openWorkspace() {
        frame.removeAllViews();
        frame.addView(web);
        web.loadUrl(WORKSPACE);
    }

    private void showConnectionError() {
        showMessage(R.string.connection_error, R.string.retry, this::openWorkspace);
    }

    private void showMessage(int messageId, int actionId, Runnable action) {
        frame.removeAllViews();
        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setGravity(Gravity.CENTER);
        panel.setPadding(40, 20, 40, 20);
        TextView message = new TextView(this);
        message.setGravity(Gravity.CENTER);
        message.setText(messageId);
        panel.addView(message);
        Button retry = new Button(this);
        retry.setText(actionId);
        retry.setOnClickListener(view -> action.run());
        panel.addView(retry);
        Button update = new Button(this);
        update.setText("Check for app updates");
        update.setOnClickListener(view -> updater.check(true));
        panel.addView(update);
        frame.addView(panel);
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == WorkspaceFiles.SAVE_FILE) {
            files.saveResult(result, data == null ? null : data.getData());
            return;
        }
        if (request == WebApkUpdater.PERMISSION_REQUEST) { updater.permissionReturned(); return; }
        if (request == CAPTURE_PHOTO) {
            boolean captured = result == RESULT_OK && captureFile != null && captureFile.length() > 0;
            if (result == RESULT_OK && captureFile != null && !captured) {
                Toast.makeText(this, R.string.camera_empty, Toast.LENGTH_LONG).show();
            }
            finishCapture(captured);
            return;
        }
        if (request != PICK_FILES || pendingFiles == null) return;
        ArrayList<Uri> files = new ArrayList<>();
        if (result == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                for (int i = 0; i < data.getClipData().getItemCount(); i++) {
                    addDocument(files, data.getClipData().getItemAt(i).getUri());
                }
            } else {
                addDocument(files, data.getData());
            }
        }
        finishPicker(files.isEmpty() ? null : files.toArray(new Uri[0]));
    }

    private static void addDocument(ArrayList<Uri> files, Uri uri) {
        if (uri != null && "content".equals(uri.getScheme())) files.add(uri);
    }

    private void finishCapture(boolean captured) {
        Uri photo = captureUri;
        if (photo != null) revokeUriPermission(photo, CAPTURE_GRANTS);
        if (!captured && captureFile != null) captureFile.delete();
        captureUri = null;
        captureFile = null;
        finishPicker(captured && photo != null ? new Uri[]{photo} : null);
    }

    private void finishPicker(Uri[] selection) {
        ValueCallback<Uri[]> callback = pendingFiles;
        pendingFiles = null;
        if (callback != null) callback.onReceiveValue(selection);
    }

    @Override public void onBackPressed() {
        if (web.canGoBack() && web.getParent() == frame) web.goBack();
        else super.onBackPressed();
    }

    @Override protected void onResume() {
        super.onResume();
        updater.resume();
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        updater.save(state);
        files.save(state);
        super.onSaveInstanceState(state);
    }

    @Override protected void onPause() {
        updater.pause();
        super.onPause();
        CookieManager.getInstance().flush();
    }

    @Override protected void onDestroy() {
        files.close();
        updater.close();
        finishCapture(false);
        frame.removeAllViews();
        web.destroy();
        super.onDestroy();
    }
}
