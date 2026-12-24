package app.readtrail;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.drawable.Drawable;
import android.graphics.pdf.PdfRenderer;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.ScaleGestureDetector;
import android.view.View;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.io.File;
import java.io.IOException;
import org.json.JSONObject;

public final class PdfReaderActivity extends Activity {
    private static final int FIT_PAGE = -1;
    private static final int FIT_WIDTH = -2;
    private static final int AUTO = -3;
    private static final int[] ZOOM_PRESETS = {FIT_PAGE, FIT_WIDTH, AUTO};
    private static final String[] ZOOM_LABELS = {"适合页面", "适合页宽", "自动缩放"};
    private Ui ui;
    private Store store;
    private String id;
    private ImageView image;
    private FrameLayout viewport;
    private Button mode, zoomButton;
    private ScrollView tiledViewport;
    private int zoom;
    private float panX, panY;
    private PdfTiledView strip;
    private float[] aspectRatios;
    private TextView status;
    private Button previous, next;
    private int page, count;
    private boolean rendering;
    // Open, render and close on Ui.WORK so the renderer owns at most one open page.
    private PdfRenderer renderer;

    @Override protected void attachBaseContext(Context base) {
        super.attachBaseContext(Ui.themed(base));
    }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        id = getIntent().getStringExtra("id");
        store = new Store(this);
        if (id == null || !id.matches("pdf-[A-Za-z0-9_-]+") || !store.pdf(id).isFile()) {
            finish();
            return;
        }
        ui = new Ui(this);
        zoom = store.prefs.getInt("pdfZoom." + id, AUTO);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        Button shelf = ui.button("书架", false);
        shelf.setOnClickListener(v -> finish());
        LinearLayout toolbar = new LinearLayout(this);
        toolbar.addView(shelf);
        mode = ui.button("漫画平铺", false);
        mode.setEnabled(false);
        mode.setOnClickListener(v -> toggleTiled());
        toolbar.addView(mode);
        zoomButton = ui.button(zoomLabel(), false);
        zoomButton.setOnClickListener(v -> chooseZoom());
        toolbar.addView(zoomButton);
        root.addView(toolbar);
        image = new ImageView(this);
        image.setScaleType(ImageView.ScaleType.MATRIX);
        image.addOnLayoutChangeListener((view, l, t, r, b, oldL, oldT, oldR, oldB) -> positionImage());
        enableSwipe();
        viewport = new ZoomViewport(this);
        viewport.addView(image, new FrameLayout.LayoutParams(-1, -1));
        root.addView(viewport, new LinearLayout.LayoutParams(-1, 0, 1));
        LinearLayout controls = new LinearLayout(this);
        controls.setGravity(Gravity.CENTER_VERTICAL);
        previous = ui.button("上一页", false);
        next = ui.button("下一页", false);
        status = ui.text("正在打开 PDF…", 15, ui.ink);
        status.setGravity(Gravity.CENTER);
        controls.addView(previous);
        controls.addView(status, new LinearLayout.LayoutParams(0, -2, 1));
        controls.addView(next);
        root.addView(controls);
        previous.setOnClickListener(v -> goTo(page - 1));
        next.setOnClickListener(v -> goTo(page + 1));
        updateButtons();
        ui.frame(root, ui.paper);

        Ui.WORK.execute(() -> {
            try {
                renderer = open(store.pdf(id));
                int pages = renderer.getPageCount();
                int savedPage = store.readRecord(id).optJSONObject("position").optInt("block");
                Ui.MAIN.post(() -> {
                    if (inactive()) return;
                    count = pages;
                    if (count == 0) status.setText("PDF 没有可阅读的页面。");
                    else {
                        page = Math.max(0, Math.min(savedPage, count - 1));
                        image.post(() -> {
                            if (inactive()) return;
                            if (store.prefs.getBoolean("pdfTiled." + id, false)) toggleTiled();
                            else showPage(page);
                        });
                    }
                });
            } catch (IOException | RuntimeException error) {
                Ui.MAIN.post(() -> {
                    if (!inactive()) status.setText("无法打开 PDF。");
                });
            }
        });
    }

    private String zoomLabel() {
        return zoom > 0 ? "缩放 " + zoom + "%" : "缩放";
    }

    private void chooseZoom() {
        int selected = -1;
        for (int i = 0; i < ZOOM_PRESETS.length; i++) {
            if (ZOOM_PRESETS[i] == zoom) selected = i;
        }
        ui.show(new AlertDialog.Builder(this).setTitle("PDF 缩放")
            .setSingleChoiceItems(ZOOM_LABELS, selected, (dialog, which) -> {
                dialog.dismiss();
                int requested = ZOOM_PRESETS[which];
                if (zoom == requested) return;
                zoom = requested;
                saveZoom();
                if (strip != null) {
                    unmountTiled();
                    mountTiled();
                } else {
                    panX = panY = 0;
                    positionImage();
                    showPage(page);
                }
            }));
    }

    private void saveZoom() {
        zoomButton.setText(zoomLabel());
        store.prefs.edit().putInt("pdfZoom." + id, zoom).apply();
    }

    private boolean usePageWidth(float aspect) {
        return zoom == FIT_WIDTH || (zoom == AUTO && aspect <= 1);
    }

    private float fitPageHeight(float aspect) {
        return Math.min(viewport.getWidth() / aspect, viewport.getHeight());
    }

    private float scaledPageHeight(float aspect) {
        float fitPage = fitPageHeight(aspect);
        if (zoom > 0) return fitPage * zoom / 100f;
        return usePageWidth(aspect) ? viewport.getWidth() / aspect : fitPage;
    }

    private int tiledPageHeight(int index) {
        return Math.max(1, Math.round(scaledPageHeight(aspectRatios[index])));
    }

    private final class ZoomViewport extends FrameLayout {
        private final ScaleGestureDetector gesture;
        private boolean multiTouch;
        private float percent, initialPercent;
        private float focusX, focusY;
        private double tiledAnchor;
        private float verticalAnchor;
        private int anchorPage;

        ZoomViewport(Context context) {
            super(context);
            gesture = new ScaleGestureDetector(context, new ScaleGestureDetector.SimpleOnScaleGestureListener() {
                @Override public boolean onScaleBegin(ScaleGestureDetector detector) {
                    if (rendering || count == 0 || (strip == null && image.getDrawable() == null)) return false;
                    if (strip != null) {
                        focusX = detector.getFocusX();
                        focusY = detector.getFocusY();
                        tiledAnchor = strip.anchorAt(focusX);
                        anchorPage = Math.min(count - 1, (int) tiledAnchor);
                        float aspect = aspectRatios[anchorPage];
                        initialPercent = 100f * scaledPageHeight(aspect) / fitPageHeight(aspect);
                        verticalAnchor = (tiledViewport.getScrollY() + focusY - tiledViewport.getTop() - strip.getHeight() / 2f)
                            / tiledPageHeight(anchorPage);
                    } else {
                        Drawable drawable = image.getDrawable();
                        float aspect = (float) drawable.getIntrinsicWidth() / drawable.getIntrinsicHeight();
                        initialPercent = 100f * scaledPageHeight(aspect) / fitPageHeight(aspect);
                    }
                    percent = initialPercent;
                    return true;
                }

                @Override public boolean onScale(ScaleGestureDetector detector) {
                    float before = percent;
                    percent = Math.max(Math.min(25, initialPercent), Math.min(Math.max(400, initialPercent), percent * detector.getScaleFactor()));
                    if (strip != null) {
                        float factor = percent / initialPercent;
                        tiledViewport.setPivotX(focusX);
                        tiledViewport.setPivotY(focusY - tiledViewport.getTop());
                        tiledViewport.setScaleX(factor);
                        tiledViewport.setScaleY(factor);
                    } else {
                        zoom = Math.round(percent);
                        float factor = percent / before;
                        float x = detector.getFocusX() - getWidth() / 2f;
                        float y = detector.getFocusY() - getHeight() / 2f;
                        panX = x + (panX - x) * factor;
                        panY = y + (panY - y) * factor;
                        positionImage();
                    }
                    return true;
                }

                @Override public void onScaleEnd(ScaleGestureDetector detector) {
                    if (percent == initialPercent) return;
                    zoom = Math.round(percent);
                    saveZoom();
                    if (strip == null) {
                        showPage(page);
                    } else {
                        unmountTiled();
                        mountTiled();
                        strip.restoreAnchor(tiledAnchor, focusX);
                        ScrollView scroller = tiledViewport;
                        scroller.post(() -> {
                            if (scroller == tiledViewport) {
                                float y = strip.getHeight() / 2f + verticalAnchor * tiledPageHeight(anchorPage);
                                scroller.scrollTo(0, Math.round(y - focusY + scroller.getTop()));
                            }
                        });
                    }
                }
            });
            gesture.setQuickScaleEnabled(false);
        }

        @Override public boolean dispatchTouchEvent(MotionEvent event) {
            if (event.getActionMasked() == MotionEvent.ACTION_DOWN) multiTouch = false;
            if (!multiTouch && event.getActionMasked() == MotionEvent.ACTION_POINTER_DOWN) {
                MotionEvent cancel = MotionEvent.obtain(event);
                cancel.setAction(MotionEvent.ACTION_CANCEL);
                super.dispatchTouchEvent(cancel);
                cancel.recycle();
                multiTouch = true;
            }
            gesture.onTouchEvent(event);
            return multiTouch || super.dispatchTouchEvent(event);
        }
    }

    private boolean positionImage() {
        Drawable drawable = image.getDrawable();
        if (drawable == null || image.getWidth() == 0 || image.getHeight() == 0) return false;
        int width = drawable.getIntrinsicWidth();
        int height = drawable.getIntrinsicHeight();
        float scale = scaledPageHeight((float) width / height) / height;
        float remainingX = image.getWidth() - width * scale;
        float remainingY = image.getHeight() - height * scale;
        float limitX = Math.max(0, -remainingX / 2);
        float limitY = Math.max(0, -remainingY / 2);
        panX = Math.max(-limitX, Math.min(limitX, panX));
        panY = Math.max(-limitY, Math.min(limitY, panY));
        Matrix matrix = new Matrix();
        matrix.setScale(scale, scale);
        matrix.postTranslate(remainingX / 2 + panX, remainingY / 2 + panY);
        image.setImageMatrix(matrix);
        return limitX > 0;
    }

    private void goTo(int target) {
        if (strip == null) showPage(target);
        else strip.goToPage(target);
    }

    private void toggleTiled() {
        if (strip != null) {
            unmountTiled();
            image.setVisibility(View.VISIBLE);
            mode.setText("漫画平铺");
            store.prefs.edit().putBoolean("pdfTiled." + id, false).apply();
            showPage(page);
            return;
        }
        if (aspectRatios != null) {
            mountTiled();
            return;
        }
        rendering = true;
        updateButtons();
        status.setText("正在准备平铺…");
        Ui.WORK.execute(() -> {
            float[] ratios = new float[count];
            try {
                for (int index = 0; index < ratios.length; index++) {
                    try (PdfRenderer.Page pdfPage = renderer.openPage(index)) {
                        ratios[index] = (float) pdfPage.getWidth() / pdfPage.getHeight();
                    }
                }
                Ui.MAIN.post(() -> {
                    if (inactive()) return;
                    aspectRatios = ratios;
                    rendering = false;
                    mountTiled();
                });
            } catch (RuntimeException error) {
                Ui.MAIN.post(() -> {
                    if (inactive()) return;
                    rendering = false;
                    showPage(page);
                    ui.toast("无法启用漫画平铺。");
                });
            }
        });
    }

    private void mountTiled() {
        image.setVisibility(View.INVISIBLE);
        image.setImageDrawable(null);
        mode.setText("单页阅读");
        store.prefs.edit().putBoolean("pdfTiled." + id, true).apply();
        int height = 0;
        int[] widths = new int[count];
        int[] heights = new int[count];
        for (int index = 0; index < count; index++) {
            float pageHeight = scaledPageHeight(aspectRatios[index]);
            heights[index] = tiledPageHeight(index);
            widths[index] = Math.max(1, Math.round(pageHeight * aspectRatios[index]));
            height = Math.max(height, heights[index]);
        }
        strip = new PdfTiledView(this, renderer, widths, heights, page, height, this::pageChanged);
        tiledViewport = new ScrollView(this);
        tiledViewport.setFillViewport(false);
        tiledViewport.setVerticalScrollBarEnabled(false);
        tiledViewport.addView(strip, new ScrollView.LayoutParams(-1, height));
        viewport.addView(tiledViewport,
            new FrameLayout.LayoutParams(-1, Math.min(height, viewport.getHeight()), Gravity.CENTER_VERTICAL));
        ScrollView scroller = tiledViewport;
        scroller.post(() -> {
            if (scroller == tiledViewport) scroller.scrollTo(0, (strip.getHeight() - scroller.getHeight()) / 2);
        });
        pageChanged(page);
    }

    private void unmountTiled() {
        strip.close();
        viewport.removeView(tiledViewport);
        tiledViewport = null;
        strip = null;
    }

    private void pageChanged(int target) {
        page = target;
        status.setText((page + 1) + " / " + count);
        updateButtons();
        Ui.WORK.execute(() -> savePage(target));
    }

    private void enableSwipe() {
        int threshold = ui.dp(48);
        image.setOnTouchListener(new View.OnTouchListener() {
            private float startX, startY, initialPanX, initialPanY;
            private boolean horizontalPan;
            private boolean singleFinger;

            @Override public boolean onTouch(View view, MotionEvent event) {
                switch (event.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        startX = event.getX();
                        startY = event.getY();
                        initialPanX = panX;
                        initialPanY = panY;
                        horizontalPan = positionImage();
                        singleFinger = true;
                        break;
                    case MotionEvent.ACTION_POINTER_DOWN:
                    case MotionEvent.ACTION_CANCEL:
                        singleFinger = false;
                        break;
                    case MotionEvent.ACTION_MOVE:
                        if (singleFinger) {
                            panX = initialPanX + event.getX() - startX;
                            panY = initialPanY + event.getY() - startY;
                            positionImage();
                        }
                        break;
                    case MotionEvent.ACTION_UP:
                        float dx = event.getX() - startX;
                        float dy = event.getY() - startY;
                        if (singleFinger && !horizontalPan && Math.abs(dx) >= threshold && Math.abs(dx) > Math.abs(dy)) {
                            showPage(page + (dx < 0 ? 1 : -1));
                        }
                        singleFinger = false;
                        break;
                }
                return true;
            }
        });
    }

    static PdfRenderer open(File file) throws IOException {
        ParcelFileDescriptor descriptor = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
        try {
            return new PdfRenderer(descriptor);
        } catch (IOException | RuntimeException error) {
            descriptor.close();
            throw error;
        }
    }

    static Bitmap renderPage(PdfRenderer renderer, int index, int width, int height) {
        try (PdfRenderer.Page page = renderer.openPage(index)) {
            float scale = Math.min((float) width / page.getWidth(), (float) height / page.getHeight());
            Bitmap bitmap = Bitmap.createBitmap(Math.max(1, Math.round(page.getWidth() * scale)),
                Math.max(1, Math.round(page.getHeight() * scale)), Bitmap.Config.ARGB_8888);
            bitmap.eraseColor(Color.WHITE);
            page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
            return bitmap;
        }
    }

    private boolean inactive() {
        return isFinishing() || isDestroyed();
    }

    private void showPage(int target) {
        if (rendering || target < 0 || target >= count) return;
        rendering = true;
        updateButtons();
        int scale = zoom > 0 ? Math.max(100, zoom) : 200;
        int maxWidth = Math.max(1, Math.min(2048, image.getWidth() * scale / 100));
        int maxHeight = Math.max(1, Math.min(2048, image.getHeight() * scale / 100));
        Ui.WORK.execute(() -> {
            Bitmap bitmap;
            try {
                bitmap = renderPage(renderer, target, maxWidth, maxHeight);
            } catch (RuntimeException error) {
                Ui.MAIN.post(() -> {
                    if (inactive()) return;
                    rendering = false;
                    status.setText("无法显示第 " + (target + 1) + " 页。");
                    updateButtons();
                });
                return;
            }
            Ui.MAIN.post(() -> {
                if (inactive()) {
                    bitmap.recycle();
                    return;
                }
                rendering = false;
                if (target != page) panX = panY = 0;
                image.setImageBitmap(bitmap);
                positionImage();
                image.setContentDescription("PDF 第 " + (target + 1) + " 页");
                pageChanged(target);
            });
        });
    }

    private void updateButtons() {
        mode.setEnabled(!rendering && count > 0);
        zoomButton.setEnabled(!rendering && count > 0);
        previous.setEnabled(!rendering && page > 0);
        next.setEnabled(!rendering && page + 1 < count);
    }

    private void savePage(int target) {
        try {
            JSONObject record = store.readRecord(id);
            if (record.optJSONObject("position").optInt("block") != target) {
                Records.put(record, "position", Records.position(target, 0));
                Records.put(record, "positionAt", Records.now());
                store.saveRecord(id, record);
            }
            JSONObject last = store.last();
            if (last == null || !id.equals(last.optString("id"))) {
                last = new JSONObject();
                Records.put(last, "id", id);
                Records.put(last, "at", Records.now());
                store.saveLast(last);
            }
        } catch (IOException error) {
            Ui.MAIN.post(() -> {
                if (!inactive()) ui.toast("手机上保存失败。");
            });
        }
    }

    @Override protected void onStop() {
        super.onStop();
        if (id == null || count == 0) return;
        new Sync(store).syncReading(id, true, null);
    }

    @Override protected void onDestroy() {
        if (strip != null) strip.close();
        Ui.WORK.execute(() -> {
            if (renderer != null) renderer.close();
        });
        super.onDestroy();
    }
}
