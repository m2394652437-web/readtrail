package app.readtrail;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.ImageFormat;
import android.hardware.Camera;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.ReaderException;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;
import java.io.IOException;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@SuppressWarnings("deprecation")
public final class PairScannerActivity extends Activity implements SurfaceHolder.Callback {
    private final ExecutorService decoder = Executors.newSingleThreadExecutor();
    private Camera camera;
    private FrameLayout finder;
    private SurfaceView preview;
    private TextView status;
    private boolean resumed;

    @Override
    protected void attachBaseContext(Context base) {
        super.attachBaseContext(Ui.themed(base));
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Ui ui = new Ui(this);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);

        LinearLayout header = new LinearLayout(this);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(ui.dp(16), ui.dp(8), ui.dp(16), ui.dp(8));
        TextView title = ui.text("扫码连接", 20, ui.ink);
        header.addView(title, new LinearLayout.LayoutParams(0, -2, 1));
        android.widget.Button close = ui.button("取消", false);
        close.setOnClickListener(view -> finish());
        header.addView(close);
        root.addView(header);

        finder = new FrameLayout(this);
        finder.setBackgroundColor(Color.BLACK);
        preview = new SurfaceView(this);
        finder.addView(preview, new FrameLayout.LayoutParams(-1, -1, Gravity.CENTER));
        preview.getHolder().addCallback(this);
        root.addView(finder, new LinearLayout.LayoutParams(-1, 0, 1));

        status = ui.text("将相机对准电脑上「手机连接」的二维码", 16, ui.ink);
        status.setPadding(ui.dp(16), ui.dp(14), ui.dp(16), ui.dp(14));
        root.addView(status);
        ui.frame(root, ui.bg);
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        startCamera();
    }

    @Override
    protected void onPause() {
        resumed = false;
        releaseCamera();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        decoder.shutdownNow();
        super.onDestroy();
    }

    @Override
    public void surfaceCreated(SurfaceHolder holder) {
        startCamera();
    }

    @Override
    public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {}

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {
        releaseCamera();
    }

    private void startCamera() {
        SurfaceHolder holder = preview.getHolder();
        if (!resumed || camera != null || !holder.getSurface().isValid()) return;
        try {
            Camera.CameraInfo info = new Camera.CameraInfo();
            for (int id = 0; id < Camera.getNumberOfCameras(); id++) {
                Camera.getCameraInfo(id, info);
                if (info.facing == Camera.CameraInfo.CAMERA_FACING_BACK) {
                    camera = Camera.open(id);
                    break;
                }
            }
            if (camera == null) {
                status.setText("没有可用的后置相机。");
                return;
            }

            // ZXing reads the luminance plane from the NV21 preview bytes.
            Camera.Parameters params = camera.getParameters();
            params.setPreviewFormat(ImageFormat.NV21);
            List<String> focusModes = params.getSupportedFocusModes();
            if (focusModes != null && focusModes.contains(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE)) {
                params.setFocusMode(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE);
            } else if (focusModes != null && focusModes.contains(Camera.Parameters.FOCUS_MODE_CONTINUOUS_VIDEO)) {
                params.setFocusMode(Camera.Parameters.FOCUS_MODE_CONTINUOUS_VIDEO);
            }
            camera.setParameters(params);
            Camera.Size size = camera.getParameters().getPreviewSize();
            int rotation = Surface.ROTATION_0;
            if (preview.getDisplay() != null) rotation = preview.getDisplay().getRotation();
            int orientation = (info.orientation - rotation * 90 + 360) % 360;
            camera.setDisplayOrientation(orientation);
            fitPreview(size, orientation);
            camera.setPreviewDisplay(holder);
            camera.setErrorCallback((error, source) -> {
                if (source == camera) cameraFailed();
            });
            camera.startPreview();
            requestFrame(camera, size);
        } catch (IOException | RuntimeException unavailable) {
            cameraFailed();
        }
    }

    private void fitPreview(Camera.Size size, int orientation) {
        boolean portrait = orientation == 90 || orientation == 270;
        int width = portrait ? size.height : size.width;
        int height = portrait ? size.width : size.height;
        double scale = Math.min((double) finder.getWidth() / width, (double) finder.getHeight() / height);
        if (scale > 0) {
            preview.setLayoutParams(new FrameLayout.LayoutParams(
                (int) (width * scale), (int) (height * scale), Gravity.CENTER));
        }
    }

    private void requestFrame(Camera source, Camera.Size size) {
        source.setOneShotPreviewCallback((data, current) -> {
            if (current != camera || !resumed) return;
            decoder.execute(() -> {
                String value = decode(data, size.width, size.height);
                Ui.MAIN.post(() -> {
                    if (current != camera || !resumed) return;
                    if (value != null && acceptPairing(value)) return;
                    try {
                        requestFrame(current, size);
                    } catch (RuntimeException unavailable) {
                        cameraFailed();
                    }
                });
            });
        });
    }

    private static String decode(byte[] data, int width, int height) {
        if (data == null || data.length < width * height) return null;
        try {
            PlanarYUVLuminanceSource luminance = new PlanarYUVLuminanceSource(
                data, width, height, 0, 0, width, height, false);
            return new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(luminance))).getText();
        } catch (ReaderException noQrCode) {
            return null;
        }
    }

    private boolean acceptPairing(String value) {
        Uri link = Uri.parse(value);
        String server = link.getEncodedAuthority();
        String fragment = link.getEncodedFragment();
        String code = fragment == null ? null
            : new Uri.Builder().encodedQuery(fragment).build().getQueryParameter("code");
        if (!"http".equals(link.getScheme()) || !"/pair.html".equals(link.getEncodedPath())
            || !MainActivity.validPairing(server, code)) {
            status.setText("请扫描电脑上阅迹的配对二维码。");
            return false;
        }
        releaseCamera();
        setResult(RESULT_OK, new Intent().putExtra("server", server).putExtra("code", code));
        finish();
        return true;
    }

    private void cameraFailed() {
        releaseCamera();
        status.setText("无法打开相机。请检查相机权限，或手动输入电脑地址和配对码。");
    }

    private void releaseCamera() {
        if (camera == null) return;
        Camera active = camera;
        camera = null;
        active.release();
    }
}
