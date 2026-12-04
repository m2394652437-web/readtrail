package app.readtrail;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.Shader;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.ViewGroup;
import android.view.ViewOutlineProvider;
import java.io.File;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.json.JSONObject;

// The bookshelf grid, as .shelf-grid in style.css. A long press lifts a book: dragging moves it,
// letting go where it was asks to remove it.
final class Shelf extends ViewGroup {
    interface Books {
        void open(JSONObject info);

        void remove(JSONObject info);

        void moved(List<String> ids);
    }

    private final Ui ui;
    private final Books books;
    // Layout order; children stay put so a moving book keeps its touch stream.
    private final List<View> order = new ArrayList<>();
    private final Map<View, float[]> drawn = new HashMap<>();
    private final int[] screen = new int[2];
    private int columns = 2;
    private View lifted;
    private float touchX, touchY, liftX, liftY, grabX, grabY;
    private boolean moved;
    // Lifts sooner than the system long press, which is slow on many phones.
    private static final int LIFT_DELAY = 250;
    private View pressed;
    private final Runnable liftPressed = () -> {
        if (pressed != null) lift(pressed);
    };

    Shelf(Context context, Ui ui, Books books) {
        super(context);
        this.ui = ui;
        this.books = books;
        setClipChildren(false);
    }

    void clear() {
        removeAllViews();
        order.clear();
        drawn.clear();
        lifted = null;
    }

    void add(JSONObject info, View book) {
        order.add(book);
        addView(book);
        book.setOnClickListener(view -> books.open(info));
        book.setOnTouchListener((view, event) -> drag(view, event, info));
        book.setTag(info.optString("id"));
    }

    @Override
    protected void onMeasure(int widthSpec, int heightSpec) {
        int width = MeasureSpec.getSize(widthSpec), gap = ui.dp(16);
        columns = Math.max(2, (width + gap) / (ui.dp(112) + gap));
        int cell = (width - gap * (columns - 1)) / columns, height = 0, row = 0;
        for (int index = 0; index < order.size(); index++) {
            View book = order.get(index);
            book.measure(MeasureSpec.makeMeasureSpec(cell, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED));
            row = Math.max(row, book.getMeasuredHeight());
            if (index % columns == columns - 1 || index == order.size() - 1) {
                height += row + (index == order.size() - 1 ? 0 : ui.dp(28));
                row = 0;
            }
        }
        setMeasuredDimension(width, height);
    }

    @Override
    protected void onLayout(boolean changed, int l, int t, int r, int b) {
        int gap = ui.dp(16), cell = (getWidth() - gap * (columns - 1)) / columns, top = 0;
        for (int start = 0; start < order.size(); start += columns) {
            int row = 0;
            for (int index = start; index < Math.min(order.size(), start + columns); index++) {
                View book = order.get(index);
                int left = (index - start) * (cell + gap);
                book.layout(left, top, left + cell, top + book.getMeasuredHeight());
                row = Math.max(row, book.getMeasuredHeight());
            }
            top += row + ui.dp(28);
        }
        // Each moved book slides from where it was drawn, as slideBooks in src/main.ts.
        for (View book : order) {
            float[] was = drawn.remove(book);
            if (was == null || book == lifted) continue;
            float dx = was[0] - book.getLeft(), dy = was[1] - book.getTop();
            if (dx == 0 && dy == 0) continue;
            book.animate().cancel();
            book.setTranslationX(dx);
            book.setTranslationY(dy);
            book.animate().translationX(0).translationY(0).setDuration(220).start();
        }
        if (lifted != null) follow();
    }

    private void unpress() {
        pressed = null;
        removeCallbacks(liftPressed);
    }

    private void lift(View book) {
        pressed = null;
        book.setPressed(false);
        lifted = book;
        moved = false;
        grabX = touchX - book.getLeft() - book.getTranslationX();
        grabY = touchY - book.getTop() - book.getTranslationY();
        book.animate().cancel();
        book.animate().scaleX(1.06f).scaleY(1.06f).rotation(-1.5f).translationZ(ui.dp(8)).setDuration(150).start();
        getParent().requestDisallowInterceptTouchEvent(true);
        book.performHapticFeedback(android.view.HapticFeedbackConstants.LONG_PRESS);
    }

    private boolean drag(View book, MotionEvent event, JSONObject info) {
        getLocationOnScreen(screen);
        touchX = event.getRawX() - screen[0];
        touchY = event.getRawY() - screen[1];
        if (book != lifted) {
            switch (event.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    pressed = book;
                    liftX = touchX;
                    liftY = touchY;
                    postDelayed(liftPressed, LIFT_DELAY);
                    break;
                case MotionEvent.ACTION_MOVE:
                    // Moving first is a scroll, not a drag.
                    if (Math.hypot(touchX - liftX, touchY - liftY) >= ViewConfiguration.get(getContext()).getScaledTouchSlop()) unpress();
                    break;
                case MotionEvent.ACTION_UP:
                case MotionEvent.ACTION_CANCEL:
                    unpress();
                    break;
            }
            return false;
        }
        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_MOVE:
                if (!moved && Math.hypot(touchX - liftX, touchY - liftY) < ViewConfiguration.get(getContext()).getScaledTouchSlop()) return true;
                moved = true;
                swap();
                follow();
                return true;
            case MotionEvent.ACTION_UP:
            case MotionEvent.ACTION_CANCEL:
                book.setPressed(false);
                lifted = null;
                book.animate().cancel();
                book.animate().translationX(0).translationY(0).scaleX(1).scaleY(1).rotation(0).translationZ(0).setDuration(260).start();
                if (moved) {
                    List<String> ids = new ArrayList<>();
                    for (View each : order) ids.add((String) each.getTag());
                    books.moved(ids);
                } else if (event.getActionMasked() == MotionEvent.ACTION_UP) books.remove(info);
                return true;
            default:
                return true;
        }
    }

    // The slot whose center is nearest the dragged book's center takes it, gaps included.
    // Layout slots, not drawn places, decide, so a book sliding away cannot bounce back.
    private void swap() {
        float x = touchX - grabX + lifted.getWidth() / 2f, y = touchY - grabY + lifted.getHeight() / 2f;
        int to = -1;
        double nearest = Double.MAX_VALUE;
        for (int index = 0; index < order.size(); index++) {
            View book = order.get(index);
            double distance = Math.hypot(x - (book.getLeft() + book.getRight()) / 2f, y - (book.getTop() + book.getBottom()) / 2f);
            if (distance < nearest) {
                nearest = distance;
                to = index;
            }
        }
        if (to < 0 || order.get(to) == lifted) return;
        for (View book : order) drawn.put(book, new float[] {book.getLeft() + book.getTranslationX(), book.getTop() + book.getTranslationY()});
        order.remove(lifted);
        order.add(to, lifted);
        requestLayout();
    }

    private void follow() {
        lifted.setTranslationX(touchX - grabX - lifted.getLeft());
        lifted.setTranslationY(touchY - grabY - lifted.getTop());
    }

    // A 2:3 cover, as .shelf-cover: the book's own image, or a plain book drawn on a paper gradient.
    static final class Cover extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
        private Bitmap bitmap;

        Cover(Context context, Ui ui) {
            super(context);
            setElevation(ui.dp(3));
            setOutlineProvider(ViewOutlineProvider.BOUNDS);
        }

        void show(Bitmap bitmap) {
            this.bitmap = bitmap;
            invalidate();
        }

        @Override
        protected void onMeasure(int widthSpec, int heightSpec) {
            int width = MeasureSpec.getSize(widthSpec);
            setMeasuredDimension(width, width * 3 / 2);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            int width = getWidth(), height = getHeight();
            paint.setStyle(Paint.Style.FILL);
            paint.setShader(new LinearGradient(0, 0, width * .34f, height, 0xffebe6da, 0xffddd6c5, Shader.TileMode.CLAMP));
            canvas.drawRect(0, 0, width, height, paint);
            paint.setShader(null);
            if (bitmap != null) {
                // Cropped to fill, as object-fit: cover.
                float scale = Math.max((float) width / bitmap.getWidth(), (float) height / bitmap.getHeight());
                int cropWidth = Math.round(width / scale), cropHeight = Math.round(height / scale);
                int left = (bitmap.getWidth() - cropWidth) / 2, top = (bitmap.getHeight() - cropHeight) / 2;
                canvas.drawBitmap(bitmap, new Rect(left, top, left + cropWidth, top + cropHeight), new Rect(0, 0, width, height), paint);
            } else {
                float iconWidth = width * .3f, iconHeight = iconWidth * 5 / 4, x = (width - iconWidth) / 2, y = (height - iconHeight) / 2;
                float stroke = getResources().getDisplayMetrics().density * 1.5f;
                paint.setColor(0xffa59d8a);
                canvas.drawRect(x, y, x + iconWidth * .18f, y + iconHeight, paint);
                canvas.drawRect(x + iconWidth * .29f, y + iconHeight * .35f - stroke / 2, x + iconWidth * .71f, y + iconHeight * .35f + stroke / 2, paint);
                canvas.drawRect(x + iconWidth * .29f, y + iconHeight * .52f - stroke / 2, x + iconWidth * .71f, y + iconHeight * .52f + stroke / 2, paint);
                paint.setStyle(Paint.Style.STROKE);
                paint.setStrokeWidth(stroke);
                canvas.drawRect(x, y, x + iconWidth, y + iconHeight, paint);
                paint.setStyle(Paint.Style.FILL);
            }
            // The spine's shading, over the image too.
            paint.setShader(new LinearGradient(0, 0, width * .07f, 0, new int[] {0x1a000000, 0x33ffffff, 0}, new float[] {0, .43f, 1}, Shader.TileMode.CLAMP));
            canvas.drawRect(0, 0, width * .07f, height, paint);
            paint.setShader(null);
        }

        // Decoded no larger than needed for `width` pixels.
        static Bitmap load(File file, int width) {
            BitmapFactory.Options options = new BitmapFactory.Options();
            options.inJustDecodeBounds = true;
            BitmapFactory.decodeFile(file.getPath(), options);
            options.inSampleSize = 1;
            while (options.outWidth / (options.inSampleSize * 2) >= width) options.inSampleSize *= 2;
            options.inJustDecodeBounds = false;
            try {
                return BitmapFactory.decodeFile(file.getPath(), options);
            } catch (OutOfMemoryError full) {
                return null;
            }
        }
    }
}
