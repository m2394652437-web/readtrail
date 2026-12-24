package app.readtrail;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.pdf.PdfRenderer;
import android.util.SparseArray;
import android.view.View;
import android.widget.HorizontalScrollView;
import java.util.function.IntConsumer;

/** A continuous strip with page 1 at the right edge. Only nearby pages have bitmaps. */
final class PdfTiledView extends HorizontalScrollView {
    private final PdfRenderer renderer;
    private final int[] heights;
    private final IntConsumer onPage;
    private final Strip strip;
    private final int[] edges;
    private final int stripHeight;
    private final SparseArray<Bitmap> images = new SparseArray<>();
    private int pendingPage, currentPage, leftPadding, pageHeight, viewportWidth;
    private boolean loading, closed;
    private double pendingAnchor = -1;
    private float anchorX;
    private int generation;

    PdfTiledView(Context context, PdfRenderer renderer, int[] widths, int[] heights, int page, int stripHeight, IntConsumer onPage) {
        super(context);
        this.renderer = renderer;
        this.heights = heights;
        this.onPage = onPage;
        this.stripHeight = stripHeight;
        pendingPage = currentPage = page;
        edges = new int[widths.length + 1];
        for (int index = 0; index < widths.length; index++) edges[index + 1] = edges[index] + widths[index];
        setLayoutDirection(View.LAYOUT_DIRECTION_LTR);
        setHorizontalScrollBarEnabled(false);
        strip = new Strip(context);
        addView(strip, new LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.MATCH_PARENT));
    }

    @Override protected void onMeasure(int widthSpec, int heightSpec) {
        int width = MeasureSpec.getSize(widthSpec);
        int height = stripHeight;
        if (width != viewportWidth || height != pageHeight) {
            viewportWidth = width;
            pageHeight = height;
            leftPadding = Math.max(0, width - (edges[edges.length - 1] - edges[edges.length - 2]));
            pendingPage = currentPage;
            generation++;
            images.clear();
        }
        super.onMeasure(widthSpec, MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY));
    }

    @Override protected void onLayout(boolean changed, int left, int top, int right, int bottom) {
        super.onLayout(changed, left, top, right, bottom);
        if (pendingPage >= 0) {
            int page = pendingPage;
            if (pendingAnchor >= 0) {
                int index = Math.min(heights.length - 1, (int) pendingAnchor);
                int distance = edges[index] + (int) Math.round((pendingAnchor - index) * (edges[index + 1] - edges[index]));
                scrollTo(strip.getWidth() - distance - Math.round(anchorX), 0);
                pendingAnchor = -1;
            } else scrollTo(scrollPosition(page), 0);
            pendingPage = -1;
        }
        refresh();
    }

    double anchorAt(float x) {
        int distance = Math.max(0, Math.min(edges[edges.length - 1], strip.getWidth() - getScrollX() - Math.round(x)));
        int page = pageAt(distance);
        return page + (double) (distance - edges[page]) / Math.max(1, edges[page + 1] - edges[page]);
    }

    void restoreAnchor(double anchor, float x) {
        pendingAnchor = anchor;
        anchorX = x;
    }

    private int scrollPosition(int page) {
        return strip.getWidth() - edges[page] - getWidth();
    }

    void goToPage(int page) {
        if (page >= 0 && page < heights.length) scrollTo(scrollPosition(page), 0);
    }

    void close() {
        closed = true;
        images.clear();
    }

    @Override protected void onScrollChanged(int x, int y, int oldX, int oldY) {
        super.onScrollChanged(x, y, oldX, oldY);
        refresh();
    }

    private int pageAt(int distanceFromRight) {
        int low = 0;
        int high = heights.length - 1;
        while (low < high) {
            int middle = (low + high) / 2;
            if (distanceFromRight < edges[middle + 1]) high = middle;
            else low = middle + 1;
        }
        return low;
    }

    private void refresh() {
        if (closed || pendingPage >= 0 || pageHeight <= 0 || strip.getWidth() == 0) return;
        int right = strip.getWidth() - getScrollX() - getWidth();
        int first = pageAt(right);
        int last = pageAt(right + getWidth() - 1);
        if (currentPage != first) {
            currentPage = first;
            onPage.accept(first);
        }
        int keepFirst = Math.max(0, first - 1);
        int keepLast = Math.min(heights.length - 1, last + 1);
        for (int i = images.size() - 1; i >= 0; i--) {
            int page = images.keyAt(i);
            if (page < keepFirst || page > keepLast) images.removeAt(i);
        }
        if (loading) return;
        for (int page = first; page <= last; page++) {
            if (images.indexOfKey(page) < 0) {
                load(page);
                return;
            }
        }
        if (images.indexOfKey(keepLast) < 0) load(keepLast);
        else if (images.indexOfKey(keepFirst) < 0) load(keepFirst);
    }

    private void load(int page) {
        loading = true;
        int width = Math.min(2048, edges[page + 1] - edges[page]);
        int height = Math.min(2048, heights[page]);
        int layout = generation;
        Ui.WORK.execute(() -> {
            Bitmap rendered = null;
            try {
                rendered = PdfReaderActivity.renderPage(renderer, page, width, height);
            } catch (RuntimeException | OutOfMemoryError broken) {
                // Keep the rest of the strip readable if a page fails to render.
            }
            Bitmap bitmap = rendered;
            Ui.MAIN.post(() -> {
                loading = false;
                if (closed || generation != layout) {
                    if (bitmap != null) bitmap.recycle();
                    if (!closed) refresh();
                    return;
                }
                images.put(page, bitmap);
                strip.invalidate();
                refresh();
            });
        });
    }

    private final class Strip extends View {
        private final Paint paint = new Paint(Paint.FILTER_BITMAP_FLAG);
        private final Rect clip = new Rect();
        private final Rect bounds = new Rect();

        Strip(Context context) {
            super(context);
        }

        @Override protected void onMeasure(int widthSpec, int heightSpec) {
            setMeasuredDimension(leftPadding + edges[edges.length - 1], pageHeight);
        }

        @Override protected void onDraw(Canvas canvas) {
            if (!canvas.getClipBounds(clip)) return;
            int first = pageAt(getWidth() - clip.right);
            int last = pageAt(getWidth() - clip.left - 1);
            for (int page = first; page <= last; page++) {
                int top = (getHeight() - heights[page]) / 2;
                bounds.set(getWidth() - edges[page + 1], top, getWidth() - edges[page], top + heights[page]);
                Bitmap bitmap = images.get(page);
                if (bitmap == null) {
                    paint.setColor(Color.WHITE);
                    canvas.drawRect(bounds, paint);
                } else {
                    canvas.drawBitmap(bitmap, null, bounds, paint);
                }
            }
        }
    }
}
