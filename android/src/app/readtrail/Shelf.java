package app.readtrail;

import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.ColorFilter;
import android.graphics.PixelFormat;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.Shader;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.ViewGroup;
import android.view.ViewOutlineProvider;
import java.io.File;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;
import org.json.JSONObject;

// The bookshelf grid, as .shelf-grid in style.css. A long press lifts a book: dragging moves it,
// letting go where it was asks to remove it.
final class Shelf extends ViewGroup {
    interface Books {
        void open(JSONObject info);

        void remove(JSONObject info);

        void moved(List<String> ids);

        void drop(List<String> ids, String destination, Consumer<Boolean> finish);

        void dropped(List<String> ids);
    }

    private final Ui ui;
    private final Books books;
    // Layout order; children stay put so a moving book keeps its touch stream.
    private final List<View> order = new ArrayList<>();
    private final Map<View, float[]> drawn = new HashMap<>();
    private final int[] screen = new int[2];
    private int columns = 2;
    private View lifted;
    private boolean selecting;
    private boolean reorderable = true;
    private Set<String> selected = Collections.emptySet();
    private Pile pile;
    private View dropTarget;
    private float touchX, touchY, liftX, liftY, grabX, grabY;
    private boolean moved;
    private int originalIndex;
    private Map<String, Rect> previousTiles;
    private Rect entrance;
    private final Rect viewport = new Rect();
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
        unpress();
        clearPile();
        if (lifted != null) getParent().requestDisallowInterceptTouchEvent(false);
        for (View tile : order) tile.animate().cancel();
        removeAllViews();
        order.clear();
        drawn.clear();
        lifted = null;
    }

    void add(String key, JSONObject info, View book) {
        order.add(book);
        addView(book);
        book.setOnClickListener(view -> books.open(info));
        book.setOnTouchListener((view, event) -> drag(view, event, info));
        book.setTag(key);
    }

    void allowReordering(boolean allowed) {
        reorderable = allowed;
    }

    void showSelection(boolean active, Set<String> ids) {
        selecting = active;
        selected = ids;
        if (!active) {
            unpress();
            if (pile != null) {
                clearPile();
                lifted = null;
                getParent().requestDisallowInterceptTouchEvent(false);
            }
        }
        for (View tile : order) {
            if (!((String) tile.getTag()).startsWith("book:")) continue;
            boolean checked = isSelected(tile);
            ((Cover) ((ViewGroup) tile).getChildAt(0)).checked(checked);
            if (android.os.Build.VERSION.SDK_INT >= 30) tile.setStateDescription(active ? checked ? "已选中" : "未选中" : null);
            tile.setSelected(checked);
        }
    }

    private boolean isSelected(View tile) {
        String key = (String) tile.getTag();
        return key.startsWith("book:") && selected.contains(key.substring(5));
    }

    Rect tileBounds(String key) {
        Rect visible = new Rect();
        for (View tile : order) {
            if (key.equals(tile.getTag()) && tile.getGlobalVisibleRect(visible)) return bounds(tile);
        }
        return null;
    }

    private Rect bounds(View tile) {
        tile.getLocationOnScreen(screen);
        return new Rect(screen[0], screen[1], screen[0] + tile.getWidth(), screen[1] + tile.getHeight());
    }

    void prepareUpdate(Rect from) {
        previousTiles = null;
        entrance = null;
        if (!ValueAnimator.areAnimatorsEnabled() || !isShown()) return;
        previousTiles = new HashMap<>();
        entrance = from;
        if (from != null) return;
        Rect visible = new Rect();
        for (View tile : order) {
            if (tile.getGlobalVisibleRect(visible)) previousTiles.put((String) tile.getTag(), bounds(tile));
        }
    }

    void flyInto(String source, String destination) {
        if (!ValueAnimator.areAnimatorsEnabled()) return;
        Rect from = tileBounds(source), to = tileBounds(destination);
        if (from == null || to == null) return;
        for (View tile : order) {
            if (!source.equals(tile.getTag())) continue;
            Bitmap image = Bitmap.createBitmap(tile.getWidth(), tile.getHeight(), Bitmap.Config.ARGB_8888);
            tile.draw(new Canvas(image));
            View root = getRootView();
            root.getLocationOnScreen(screen);
            from.offset(-screen[0], -screen[1]);
            to.offset(-screen[0], -screen[1]);
            BitmapDrawable cover = new BitmapDrawable(getResources(), image);
            cover.setBounds(from);
            root.getOverlay().add(cover);
            ValueAnimator flight = ValueAnimator.ofFloat(0f, 1f);
            flight.setDuration(230);
            flight.addUpdateListener(frame -> {
                float fraction = (float) frame.getAnimatedValue();
                float scale = 1f - .65f * fraction;
                int x = Math.round(from.exactCenterX() + fraction * (to.exactCenterX() - from.exactCenterX()));
                int y = Math.round(from.exactCenterY() + fraction * (to.exactCenterY() - from.exactCenterY()));
                int halfWidth = Math.round(from.width() * scale / 2);
                int halfHeight = Math.round(from.height() * scale / 2);
                cover.setBounds(x - halfWidth, y - halfHeight, x + halfWidth, y + halfHeight);
                cover.setAlpha(Math.round(255 * (1f - fraction)));
            });
            flight.addListener(new AnimatorListenerAdapter() {
                @Override public void onAnimationEnd(Animator animation) {
                    root.getOverlay().remove(cover);
                }
            });
            flight.start();
            return;
        }
    }

    private void animateUpdatedTiles() {
        Map<String, Rect> previous = previousTiles;
        Rect start = entrance;
        previousTiles = null;
        entrance = null;
        if (previous == null || !ValueAnimator.areAnimatorsEnabled()) return;
        View root = getRootView();
        root.getLocationOnScreen(screen);
        viewport.set(screen[0], screen[1], screen[0] + root.getWidth(), screen[1] + root.getHeight());
        int appeared = 0;
        for (View tile : order) {
            Rect to = bounds(tile);
            if (!Rect.intersects(viewport, to)) continue;
            Rect from = start != null ? start : previous.get(tile.getTag());
            if (start == null && to.equals(from)) continue;
            if (from != null) {
                tile.setTranslationX(from.exactCenterX() - to.exactCenterX());
                tile.setTranslationY(from.exactCenterY() - to.exactCenterY());
            } else tile.setTranslationY(ui.dp(10));
            if (start != null || from == null) {
                tile.setAlpha(0f);
                tile.setScaleX(.94f);
                tile.setScaleY(.94f);
            }
            tile.animate().alpha(1f).scaleX(1f).scaleY(1f).translationX(0f).translationY(0f)
                .setStartDelay(from == null || start != null ? Math.min(appeared++, 5) * 17L : 0L)
                .setDuration(230).start();
        }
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
            book.animate().setStartDelay(0).translationX(0).translationY(0)
                .scaleX(1).scaleY(1).rotation(0).translationZ(0).setDuration(220).start();
        }
        if (lifted != null && pile == null) follow();
        animateUpdatedTiles();
    }

    private void unpress() {
        pressed = null;
        removeCallbacks(liftPressed);
    }

    private void lift(View book) {
        pressed = null;
        book.setPressed(false);
        lifted = book;
        getParent().requestDisallowInterceptTouchEvent(true);
        book.performHapticFeedback(android.view.HapticFeedbackConstants.LONG_PRESS);
        if (selecting) {
            pile = new Pile(book);
            return;
        }
        originalIndex = order.indexOf(book);
        moved = false;
        grabX = touchX - book.getLeft() - book.getTranslationX();
        grabY = touchY - book.getTop() - book.getTranslationY();
        book.animate().cancel();
        book.setTranslationZ(ui.dp(8));
        book.animate().setStartDelay(0).scaleX(1.06f).scaleY(1.06f).rotation(-1.5f).setDuration(150).start();
    }

    private boolean drag(View book, MotionEvent event, JSONObject info) {
        getLocationOnScreen(screen);
        touchX = event.getRawX() - screen[0];
        touchY = event.getRawY() - screen[1];
        if (pile != null && lifted == null) return true;
        if (book == lifted && pile != null) return dragPile(event);
        if (book != lifted) {
            switch (event.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    if (selecting && !isSelected(book)) return false;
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
                if (reorderable) {
                    swap();
                    follow();
                }
                return true;
            case MotionEvent.ACTION_UP:
            case MotionEvent.ACTION_CANCEL:
                book.setPressed(false);
                boolean cancelled = event.getActionMasked() == MotionEvent.ACTION_CANCEL;
                if (cancelled && order.indexOf(book) != originalIndex) moveLifted(originalIndex);
                lifted = null;
                getParent().requestDisallowInterceptTouchEvent(false);
                book.animate().cancel();
                book.animate().setStartDelay(0).translationX(0).translationY(0).scaleX(1).scaleY(1).rotation(0).translationZ(0).setDuration(260).start();
                if (moved && !cancelled && reorderable) {
                    if (order.indexOf(book) != originalIndex) {
                        List<String> ids = new ArrayList<>();
                        for (View each : order) ids.add((String) each.getTag());
                        books.moved(ids);
                    }
                } else if (!moved && !cancelled) books.remove(info);
                return true;
            default:
                return true;
        }
    }

    private boolean dragPile(MotionEvent event) {
        if (event.getActionMasked() == MotionEvent.ACTION_MOVE) {
            pile.move(touchX, touchY);
            highlight(folderAt(event));
        } else if (event.getActionMasked() == MotionEvent.ACTION_UP || event.getActionMasked() == MotionEvent.ACTION_CANCEL) {
            View destination = event.getActionMasked() == MotionEvent.ACTION_UP ? folderAt(event) : null;
            Pile active = pile;
            lifted = null;
            getParent().requestDisallowInterceptTouchEvent(false);
            highlight(null);
            if (destination == null) active.settle(null, this::clearPile, false);
            else {
                Rect target = bounds(destination);
                String id = ((String) destination.getTag()).substring(6);
                books.drop(active.ids, id, saved -> {
                    Runnable finish = () -> {
                        if (pile == active) clearPile();
                        if (saved) books.dropped(active.ids);
                    };
                    if (pile == active) active.settle(saved ? target : null, finish, saved);
                    else finish.run();
                });
            }
        }
        return true;
    }

    private View folderAt(MotionEvent event) {
        if (Math.hypot(touchX - liftX, touchY - liftY) < ViewConfiguration.get(getContext()).getScaledTouchSlop()) return null;
        Rect visible = new Rect();
        for (View tile : order) {
            if (((String) tile.getTag()).startsWith("group:") && tile.getLocalVisibleRect(visible)) {
                tile.getLocationOnScreen(screen);
                visible.offset(screen[0], screen[1]);
                if (visible.contains((int) event.getRawX(), (int) event.getRawY())) return tile;
            }
        }
        return null;
    }

    private void highlight(View target) {
        if (dropTarget == target) return;
        if (dropTarget != null) dropTarget.setForeground(null);
        dropTarget = target;
        if (target != null) {
            GradientDrawable outline = new GradientDrawable();
            outline.setStroke(ui.dp(2), ui.accent);
            target.setForeground(outline);
        }
    }

    private void clearPile() {
        highlight(null);
        Pile active = pile;
        pile = null;
        if (active != null) active.close();
    }

    private final class Pile extends Drawable {
        private final View root = getRootView();
        private final List<View> sources = new ArrayList<>();
        private final List<String> ids = new ArrayList<>();
        private final List<Bitmap> images = new ArrayList<>();
        private final List<Rect> origins = new ArrayList<>();
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
        private final Rect origin;
        private final float startX = touchX, startY = touchY;
        private float dx, dy, gather, settle, settledGather;
        private Rect target;
        private ValueAnimator animator;
        private Runnable savedDrop;

        Pile(View grabbed) {
            root.getLocationOnScreen(screen);
            int rootX = screen[0], rootY = screen[1];
            for (View tile : order) {
                if (!isSelected(tile)) continue;
                sources.add(tile);
                ids.add(((String) tile.getTag()).substring(5));
            }
            int index = sources.indexOf(grabbed);
            int first = Math.max(0, Math.min(index - 2, sources.size() - 6));
            List<View> representatives = new ArrayList<>(sources.subList(first, Math.min(first + 6, sources.size())));
            representatives.remove(grabbed);
            representatives.add(0, grabbed);
            for (View tile : representatives) {
                View cover = ((ViewGroup) tile).getChildAt(0);
                Rect from = bounds(cover);
                from.offset(-rootX, -rootY);
                origins.add(from);
                Bitmap image = Bitmap.createBitmap(cover.getWidth(), cover.getHeight(), Bitmap.Config.ARGB_8888);
                // Draw the cover without the selection marker.
                ((Cover) cover).checked(false);
                cover.draw(new Canvas(image));
                ((Cover) cover).checked(true);
                images.add(image);
            }
            origin = origins.get(0);
            for (View source : sources) {
                source.animate().cancel();
                source.setAlpha(0);
            }
            setBounds(0, 0, root.getWidth(), root.getHeight());
            root.getOverlay().add(this);
            animate(220, frame -> gather = frame, () -> {});
        }

        void move(float x, float y) {
            dx = x - startX;
            dy = y - startY;
            invalidateSelf();
        }

        void settle(Rect destination, Runnable finish, boolean saved) {
            if (saved) savedDrop = finish;
            settledGather = gather;
            if (destination != null) {
                target = new Rect(destination);
                root.getLocationOnScreen(screen);
                target.offset(-screen[0], -screen[1]);
            }
            animate(240, frame -> settle = frame, () -> {
                savedDrop = null;
                finish.run();
            });
        }

        private void animate(long duration, Consumer<Float> update, Runnable finish) {
            if (animator != null) {
                animator.removeAllListeners();
                animator.cancel();
            }
            if (!ValueAnimator.areAnimatorsEnabled()) {
                update.accept(1f);
                invalidateSelf();
                finish.run();
                return;
            }
            animator = ValueAnimator.ofFloat(0f, 1f);
            animator.setDuration(duration);
            animator.addUpdateListener(frame -> {
                update.accept((float) frame.getAnimatedValue());
                invalidateSelf();
            });
            animator.addListener(new AnimatorListenerAdapter() {
                @Override public void onAnimationEnd(Animator animation) {
                    finish.run();
                }
            });
            animator.start();
        }

        void close() {
            if (animator != null) {
                animator.removeAllListeners();
                animator.cancel();
            }
            root.getOverlay().remove(this);
            for (View source : sources) source.setAlpha(1);
            if (savedDrop != null) {
                post(savedDrop);
                savedDrop = null;
            }
        }

        @Override public void draw(Canvas canvas) {
            float progress = settle > 0 ? settledGather : gather;
            paint.setAlpha(target == null ? 255 : Math.round(255 * (1f - settle)));
            for (int index = images.size() - 1; index >= 0; index--) {
                Rect from = origins.get(index);
                Rect end = target == null ? from : target;
                int side = index % 2 == 0 ? -1 : 1;
                float x = mix(from.exactCenterX(), origin.exactCenterX() + side * index * ui.dp(4), progress) + dx;
                float y = mix(from.exactCenterY(), origin.exactCenterY() - index * ui.dp(4), progress) + dy;
                float width = mix(origin.width(), target == null ? from.width() : origin.width() * .32f, settle);
                float height = mix(origin.height(), target == null ? from.height() : origin.height() * .32f, settle);
                canvas.save();
                canvas.translate(mix(x, end.exactCenterX(), settle), mix(y, end.exactCenterY(), settle));
                canvas.rotate(side * index * 2f * progress * (1f - settle));
                canvas.scale(width / images.get(index).getWidth(), height / images.get(index).getHeight());
                Bitmap image = images.get(index);
                canvas.drawBitmap(image, -image.getWidth() / 2f, -image.getHeight() / 2f, paint);
                canvas.restore();
            }
        }

        private float mix(float start, float end, float progress) {
            return start + (end - start) * progress;
        }

        @Override public void setAlpha(int alpha) {}
        @Override public void setColorFilter(ColorFilter filter) {}
        @Override public int getOpacity() { return PixelFormat.TRANSLUCENT; }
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
        moveLifted(to);
    }

    private void moveLifted(int to) {
        if (ValueAnimator.areAnimatorsEnabled()) {
            for (View book : order) drawn.put(book, new float[] {book.getX(), book.getY()});
        }
        order.remove(lifted);
        order.add(to, lifted);
        requestLayout();
    }

    private void follow() {
        lifted.setTranslationX(touchX - grabX - lifted.getLeft());
        lifted.setTranslationY(touchY - grabY - lifted.getTop());
    }

    static final class FolderCover extends ViewGroup {
        FolderCover(Context context, Ui ui, String id, List<String> entries) {
            super(context);
            setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
            setClipChildren(false);
            setClipToPadding(false);
            if (entries.isEmpty()) {
                GradientDrawable empty = new GradientDrawable();
                empty.setColor(ui.surface);
                empty.setStroke(ui.dp(1), ui.ink2, ui.dp(4), ui.dp(3));
                setBackground(empty);
                return;
            }
            int seed = 0x811c9dc5;
            for (int i = 0; i < id.length(); i++) seed = (seed ^ id.charAt(i)) * 16777619;
            int lean = (seed >>> 24) % 5 - 2;
            for (int i = entries.size() - 1; i >= 0; i--) {
                Cover cover = new Cover(context, ui);
                cover.bundled = entries.get(i).startsWith("group:");
                float spread = entries.size() == 1 ? 0f : 1f - 2f * i / (entries.size() - 1);
                cover.setRotation(lean + spread * 8);
                addView(cover);
            }
        }

        Cover cover(int index) {
            return (Cover) getChildAt(getChildCount() - 1 - index);
        }

        @Override
        protected void onMeasure(int widthSpec, int heightSpec) {
            int width = MeasureSpec.getSize(widthSpec);
            int coverWidth = Math.round(width * .78f);
            int coverSpec = MeasureSpec.makeMeasureSpec(coverWidth, MeasureSpec.EXACTLY);
            for (int i = 0; i < getChildCount(); i++) getChildAt(i).measure(coverSpec, 0);
            setMeasuredDimension(width, width * 3 / 2);
        }

        @Override
        protected void onLayout(boolean changed, int left, int top, int right, int bottom) {
            for (int i = 0; i < getChildCount(); i++) {
                View cover = getChildAt(i);
                int width = cover.getMeasuredWidth(), height = cover.getMeasuredHeight();
                int x = (getWidth() - width) / 2, y = (getHeight() - height) / 2;
                cover.layout(x, y, x + width, y + height);
                cover.setPivotX(width * .5f);
                cover.setPivotY(height * .9f);
            }
        }
    }

    // A 2:3 cover, as .shelf-cover: the book's own image, or a plain book drawn on a paper gradient.
    static final class Cover extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
        private Bitmap bitmap;
        private boolean selected;
        private boolean bundled;
        private final int accent;
        private final float checkRadius;

        Cover(Context context, Ui ui) {
            super(context);
            accent = ui.accent;
            checkRadius = ui.dp(12);
            setElevation(ui.dp(3));
            setOutlineProvider(ViewOutlineProvider.BOUNDS);
        }

        void checked(boolean checked) {
            selected = checked;
            invalidate();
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
            if (bundled) {
                paint.setColor(0xffe9dcbc);
                canvas.drawRect(width * .62f, 0, width * .71f, height, paint);
                canvas.drawRect(0, height * .64f, width, height * .70f, paint);
            }
            if (selected) {
                float radius = checkRadius;
                float x = width - radius * 1.45f, y = radius * 1.45f;
                paint.setColor(accent);
                canvas.drawCircle(x, y, radius, paint);
                paint.setColor(0xffffffff);
                paint.setStrokeWidth(radius * .18f);
                canvas.drawLine(x - radius * .45f, y, x - radius * .12f, y + radius * .33f, paint);
                canvas.drawLine(x - radius * .12f, y + radius * .33f, x + radius * .48f, y - radius * .35f, paint);
            }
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
