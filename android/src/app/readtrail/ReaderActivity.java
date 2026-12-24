package app.readtrail;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Bundle;
import android.text.InputType;
import android.text.SpannableStringBuilder;
import android.text.Spanned;
import android.text.TextPaint;
import android.text.TextUtils;
import android.text.style.BackgroundColorSpan;
import android.text.style.ClickableSpan;
import android.text.style.ForegroundColorSpan;
import android.text.style.RelativeSizeSpan;
import android.text.style.ReplacementSpan;
import android.text.style.StrikethroughSpan;
import android.text.style.StyleSpan;
import android.text.style.SubscriptSpan;
import android.text.style.SuperscriptSpan;
import android.text.style.TypefaceSpan;
import android.text.style.UnderlineSpan;
import android.util.LruCache;
import android.util.SparseArray;
import android.util.TypedValue;
import android.view.ActionMode;
import android.view.GestureDetector;
import android.view.Gravity;
import android.view.Menu;
import android.view.MenuItem;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.widget.AbsListView;
import android.widget.BaseAdapter;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.ScrollView;
import android.widget.TextView;
import java.io.File;
import java.io.IOException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

// One book as a scrolling list of its blocks, with the web app's underlines, notes and reading sessions.
public class ReaderActivity extends Activity {
    private static final long IDLE = 2 * 60 * 1000, QUALIFY = 10 * 60 * 1000;
    private static final Pattern HEADING = Pattern.compile("^(#{1,6})[ \\t]+(?=\\S)");
    private static final Pattern INLINE =
        Pattern.compile("(`)([^`]+)\\1|(\\*\\*|__)(?=\\S)(.+?)(?<=\\S)\\3|(\\*)(?=\\S)([^*]+?)(?<=\\S)\\5");
    private static final Pattern RGB = Pattern.compile("^rgba?\\((\\d+), (\\d+), (\\d+)");
    private static final int NOTE = 1, UNDERLINE = 2, ERASE = 3, COPY = 4, VOCAB = 5;

    private Ui ui;
    private Store store;
    private Sync sync;
    private String id;
    private ListView list;
    private BaseAdapter adapter;
    private TextView title;
    // Where each jump left from: {block, its top}, newest first.
    private final ArrayDeque<int[]> returns = new ArrayDeque<>();
    private Button back;
    private Button toc;
    private int fontSize;
    // The rest of 阅读设置, as index.html: line height, typeface, underline color (0 for the theme's), width in rem.
    private float lineHeight;
    private Typeface typeface;
    private int underlineColor;
    private int readingWidth;
    // The selection as {{block, offset}, {block, offset}}, offsets in the blocks' source text, start first.
    // Our own, not TextView's: a TextView holds one block, and a selection may span several.
    private int[][] selection;
    private Handle startHandle, endHandle;
    private LinearLayout selectionBar;
    private Button eraseButton;
    // The search hit shown marked: {block, start, length} in the block's source text.
    private int[] hit;
    private AlertDialog notesDialog;
    private LinearLayout notesBar, notesBox;
    private Set<String> selectedNotes;
    private final Set<String> openGroups = new HashSet<>();

    private String[] texts = {};
    private int[] offsets = {};
    private boolean markdown;
    private JSONObject epub;
    private int[] chapters = {};
    private final Map<String, Integer> assets = new HashMap<>();
    private final SparseArray<List<JSONObject>> images = new SparseArray<>(), styles = new SparseArray<>();
    private Rendered[] rendered = {};
    private final LruCache<Integer, Bitmap> bitmaps = new LruCache<Integer, Bitmap>((int) (Runtime.getRuntime().maxMemory() / 8)) {
        @Override
        protected int sizeOf(Integer key, Bitmap value) {
            return value.getByteCount();
        }
    };

    private JSONObject record, session;
    private long lastInput;
    private final Runnable idle = () -> endSession(lastInput + IDLE);

    // A block's text as shown, and where images were put into it (as offsets in the block's own text).
    private static final class Rendered {
        final CharSequence text;
        final int[] images;
        final boolean heading;

        Rendered(CharSequence text, int[] images, boolean heading) {
            this.text = text;
            this.images = images;
            this.heading = heading;
        }
    }

    @Override
    protected void attachBaseContext(android.content.Context base) {
        super.attachBaseContext(Ui.themed(base));
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        ui = new Ui(this);
        store = new Store(this);
        sync = new Sync(store);
        id = getIntent().getStringExtra("id");
        fontSize = store.prefs.getInt("fontSize", 20);
        lineHeight = store.prefs.getFloat("lineSpacing", 1.85f);
        typeface = Typeface.SERIF;
        underlineColor = store.prefs.getInt("underlineColor", 0);
        readingWidth = store.prefs.getInt("readingWidth", 70);

        LinearLayout page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        LinearLayout bar = new LinearLayout(this);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(ui.dp(8), ui.dp(6), ui.dp(8), ui.dp(6));
        bar.setBackgroundColor(ui.surface);
        bar.addView(barButton("书架", view -> finish()));
        title = ui.text("正在打开…", 15, ui.ink2);
        title.setSingleLine();
        title.setEllipsize(TextUtils.TruncateAt.END);
        title.setPadding(ui.dp(8), 0, ui.dp(8), 0);
        bar.addView(title, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
        back = barButton("返回", view -> goBack());
        back.setVisibility(View.GONE);
        bar.addView(back);
        toc = barButton("目录", view -> showToc());
        toc.setVisibility(View.GONE);
        bar.addView(toc);
        bar.addView(barButton("笔记", view -> showNotes()));
        bar.addView(barButton("设置", view -> showSettings()));
        page.addView(bar);

        list = new ListView(this);
        list.setDivider(null);
        list.setVerticalScrollBarEnabled(false);
        list.setSelector(android.R.color.transparent);
        list.setItemsCanFocus(true);
        list.setPadding(ui.dp(20), ui.dp(16), ui.dp(20), ui.dp(16));
        list.setClipToPadding(false);
        // 阅读区宽度 only narrows the text on screens wider than it, as --reading-width does.
        list.addOnLayoutChangeListener((view, left, top, right, bottom, l, t, r, b) -> {
            int side = Math.max(ui.dp(20), (right - left - ui.dp(readingWidth * 16)) / 2);
            if (side != list.getPaddingLeft()) list.post(() -> list.setPadding(side, ui.dp(16), side, ui.dp(16)));
        });
        list.setOnScrollListener(new AbsListView.OnScrollListener() {
            @Override
            public void onScrollStateChanged(AbsListView view, int scroll) {
                if (scroll == SCROLL_STATE_IDLE) checkpoint(list.getFirstVisiblePosition());
                else input();
            }

            @Override
            public void onScroll(AbsListView view, int first, int visible, int total) {}
        });
        // Images are as wide as the page, so a new width needs new ones.
        list.addOnLayoutChangeListener((view, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom) -> {
            if (right - left != oldRight - oldLeft && adapter != null) {
                rendered = new Rendered[texts.length];
                bitmaps.evictAll();
                adapter.notifyDataSetChanged();
            }
        });
        android.widget.FrameLayout reading = new android.widget.FrameLayout(this);
        reading.addView(list);
        startHandle = new Handle(true);
        endHandle = new Handle(false);
        reading.addView(startHandle, new android.widget.FrameLayout.LayoutParams(ui.dp(32), ui.dp(32)));
        reading.addView(endHandle, new android.widget.FrameLayout.LayoutParams(ui.dp(32), ui.dp(32)));
        page.addView(reading, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));
        selectionBar = new LinearLayout(this);
        selectionBar.setGravity(Gravity.CENTER_VERTICAL);
        selectionBar.setPadding(ui.dp(8), ui.dp(6), ui.dp(8), ui.dp(6));
        selectionBar.setBackgroundColor(ui.surface);
        selectionBar.setVisibility(View.GONE);
        selectionBar.addView(barButton("做笔记", view -> act(NOTE)));
        selectionBar.addView(barButton("生词", view -> act(VOCAB)));
        selectionBar.addView(barButton("画线", view -> act(UNDERLINE)));
        eraseButton = barButton("删除画线", view -> act(ERASE));
        selectionBar.addView(eraseButton);
        selectionBar.addView(barButton("复制", view -> act(COPY)));
        selectionBar.addView(new View(this), new LinearLayout.LayoutParams(0, 1, 1));
        selectionBar.addView(barButton("取消", view -> select(null)));
        page.addView(selectionBar);
        ui.frame(page, ui.paper);

        // Taps go to the list, which takes every touch; a block's TextView alone would not see the lift.
        GestureDetector taps = new GestureDetector(this, new GestureDetector.SimpleOnGestureListener() {
            @Override
            public boolean onSingleTapConfirmed(MotionEvent event) {
                if (selection != null) {
                    select(null);
                    return false;
                }
                TextView view = blockAt(event.getX(), event.getY());
                if (view != null) tap(view, view.getOffsetForPosition(event.getX() - view.getLeft(), event.getY() - view.getTop()));
                return false;
            }

            // On the second tap's lift, so the word picked is under the second tap.
            @Override
            public boolean onDoubleTapEvent(MotionEvent event) {
                if (event.getActionMasked() == MotionEvent.ACTION_UP) selectWord(event.getX(), event.getY());
                return false;
            }
        });
        list.setOnTouchListener((touched, event) -> {
            taps.onTouchEvent(event);
            return false;
        });
        list.getViewTreeObserver().addOnPreDrawListener(() -> {
            placeHandles();
            return true;
        });

        Ui.WORK.execute(() -> {
            try {
                JSONObject book = new JSONObject(Store.read(store.book(id)));
                Typeface face = typeface(store.prefs.getString("readingFont", "serif"));
                Ui.MAIN.post(() -> {
                    typeface = face;
                    opened(book);
                });
            } catch (IOException | JSONException | OutOfMemoryError broken) {
                Ui.MAIN.post(() -> {
                    ui.toast("打不开这本书。");
                    finish();
                });
            }
        });
    }

    private Button barButton(String text, View.OnClickListener click) {
        Button button = ui.button(text, false);
        button.setPadding(ui.dp(10), 0, ui.dp(10), 0);
        button.setMinWidth(0);
        button.setMinimumWidth(0);
        button.setOnClickListener(click);
        return button;
    }

    private void opened(JSONObject book) {
        if (isDestroyed()) return;
        List<JSONObject> blocks = Records.objects(book.optJSONArray("blocks"));
        texts = new String[blocks.size()];
        offsets = new int[blocks.size()];
        for (int index = 0; index < texts.length; index++) {
            texts[index] = blocks.get(index).optString("text");
            offsets[index] = blocks.get(index).optInt("offset");
        }
        if (texts.length == 0) {
            texts = new String[] {""};
            offsets = new int[] {0};
        }
        title.setText(book.optString("name"));
        markdown = book.optString("name").matches("(?is).*\\.m(?:d|arkdown)");
        epub = book.optJSONObject("epub");
        if (epub != null) prepareEpub();
        rendered = new Rendered[texts.length];
        record = store.readRecord(id);
        adapter = new BaseAdapter() {
            @Override
            public int getCount() {
                return texts.length;
            }

            @Override
            public Object getItem(int position) {
                return null;
            }

            @Override
            public long getItemId(int position) {
                return position;
            }

            @Override
            public boolean areAllItemsEnabled() {
                return false;
            }

            @Override
            public boolean isEnabled(int position) {
                return false;
            }

            @Override
            public View getView(int position, View convert, ViewGroup parent) {
                TextView view = convert != null ? (TextView) convert : blockView();
                bind(view, position);
                return view;
            }
        };
        list.setAdapter(adapter);
        list.setSelection(clamp(record.optJSONObject("position").optInt("block")));
        JSONObject last = store.last();
        if (last == null || !last.optString("id").equals(id)) saveLast();
        catchUp();
    }

    private int clamp(int block) {
        return Math.max(0, Math.min(texts.length - 1, block));
    }

    private int blockAt(int offset) {
        int low = 0, high = offsets.length - 1;
        while (low < high) {
            int middle = (low + high + 1) / 2;
            if (offsets[middle] <= offset) low = middle;
            else high = middle - 1;
        }
        return low;
    }

    private static <T> List<T> listAt(SparseArray<List<T>> lists, int index) {
        List<T> list = lists.get(index);
        if (list == null) lists.put(index, list = new ArrayList<>());
        return list;
    }

    // As prepareEpub in src/main.ts: images and styles grouped by the block they fall in.
    private void prepareEpub() {
        List<JSONObject> list = Records.objects(epub.optJSONArray("chapters"));
        chapters = new int[list.size()];
        for (int index = 0; index < chapters.length; index++) chapters[index] = list.get(index).optInt("offset");
        JSONArray entries = epub.optJSONArray("assets");
        for (int index = 0; entries != null && index < entries.length(); index++) {
            JSONArray entry = entries.optJSONArray(index);
            if (entry != null) assets.put(entry.optString(0), index);
        }
        for (JSONObject image : Records.objects(epub.optJSONArray("images"))) {
            int index = blockAt(image.optInt("offset"));
            Records.put(image, "offset", Math.min(image.optInt("offset"), offsets[index] + texts[index].length()));
            listAt(images, index).add(image);
        }
        for (int at = 0; at < images.size(); at++) {
            images.valueAt(at).sort((left, right) -> {
                int order = Integer.compare(left.optInt("offset"), right.optInt("offset"));
                if (order == 0) order = Integer.compare(left.optInt("chapter"), right.optInt("chapter"));
                return order != 0 ? order : Integer.compare(left.optInt("order"), right.optInt("order"));
            });
        }
        for (JSONObject span : Records.objects(epub.optJSONArray("spans"))) {
            int start = span.optInt("start"), end = span.optInt("end");
            for (int index = blockAt(start), last = blockAt(end - 1); index <= last; index++) {
                String text = texts[index];
                if (!text.isEmpty() && offsets[index] < end && offsets[index] + text.length() > start) listAt(styles, index).add(span);
            }
        }
        JSONArray contents = epub.optJSONArray("toc");
        toc.setVisibility(contents != null && contents.length() > 0 ? View.VISIBLE : View.GONE);
    }

    private TextView blockView() {
        TextView view = new TextView(this);
        view.setTextColor(ui.ink);
        view.setLinkTextColor(ui.accent);
        return view;
    }

    private void bind(TextView view, int index) {
        Rendered block = rendered(index);
        float px = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, fontSize, getResources().getDisplayMetrics());
        view.setTag(index);
        view.setTextSize(TypedValue.COMPLEX_UNIT_PX, px);
        view.setTypeface(typeface);
        // The web app's line-height, added as space so image lines do not grow with it.
        view.setLineSpacing(px * (lineHeight - 1.15f), 1);
        view.setText(block.text);
        view.setPadding(0, block.heading ? Math.round(px * 1.4f) : 0, 0, Math.round(px * (block.heading ? .6f : .5f)));
    }

    private Rendered rendered(int index) {
        if (rendered[index] == null) rendered[index] = render(index);
        return rendered[index];
    }

    // As renderBlock in src/main.ts. Source text stays whole (markdown syntax is hidden, not removed),
    // so selections map back to source offsets by skipping only the inserted image characters.
    private Rendered render(int index) {
        String text = texts[index];
        int base = offsets[index];
        List<JSONObject> pictures = images.get(index), spans = styles.get(index);
        SpannableStringBuilder out = new SpannableStringBuilder(text);
        if (text.isEmpty() && pictures == null && spans == null) {
            out.append(' ');
            out.setSpan(new RelativeSizeSpan(.5f), 0, 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            return new Rendered(out, new int[0], false);
        }
        List<Integer> inserted = new ArrayList<>();
        if (pictures != null) {
            int added = 0;
            for (JSONObject image : pictures) {
                Integer asset = assets.get(image.optString("key"));
                if (asset == null) continue;
                JSONArray entry = epub.optJSONArray("assets").optJSONArray(asset);
                int at = image.optInt("offset") - base;
                out.insert(at + added, "￼");
                out.setSpan(new Picture(asset, entry.optInt(1), entry.optInt(2)), at + added, at + added + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                inserted.add(at);
                added++;
            }
        }
        int[] points = new int[inserted.size()];
        for (int at = 0; at < points.length; at++) points[at] = inserted.get(at);

        int level = 0;
        if (spans != null) {
            for (JSONObject span : spans) {
                String tag = span.optString("tag");
                if (tag.matches("h[1-6]")) {
                    if (level == 0) level = tag.charAt(1) - '0';
                    continue;
                }
                int from = shown(points, Math.max(base, span.optInt("start")) - base, true);
                int to = shown(points, Math.min(base + text.length(), span.optInt("end")) - base, false);
                if (from >= to) continue;
                String color = span.optString("color", "");
                if (!color.isEmpty() && !isGray(color)) out.setSpan(new ForegroundColorSpan(parseColor(color)), from, to, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                if (span.has("scale")) out.setSpan(new RelativeSizeSpan((float) span.optDouble("scale", 1)), from, to, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                for (Object style : styleOf(span)) out.setSpan(style, from, to, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            }
        }
        if (markdown) {
            Matcher heading = HEADING.matcher(text);
            int cursor = 0;
            if (heading.find()) {
                level = Math.min(6, heading.group(1).length() + 1);
                cursor = heading.end();
                out.setSpan(new Hidden(), 0, cursor, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            }
            Matcher inline = INLINE.matcher(text).region(cursor, text.length());
            while (inline.find()) {
                int start = inline.start(), end = inline.end();
                int delimiter = (inline.group(1) != null ? inline.group(1) : inline.group(3) != null ? inline.group(3) : inline.group(5)).length();
                out.setSpan(new Hidden(), start, start + delimiter, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                out.setSpan(new Hidden(), end - delimiter, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                String tag = inline.group(1) != null ? "code" : inline.group(3) != null ? "strong" : "em";
                for (Object style : styleOf(tag)) out.setSpan(style, start + delimiter, end - delimiter, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            }
        }
        if (level > 0) {
            out.setSpan(new RelativeSizeSpan(level <= 2 ? 1.5f : level == 3 ? 1.25f : 1.1f), 0, out.length(), Spanned.SPAN_INCLUSIVE_INCLUSIVE);
            out.setSpan(new StyleSpan(Typeface.BOLD), 0, out.length(), Spanned.SPAN_INCLUSIVE_INCLUSIVE);
        }
        for (JSONObject note : Records.objects(record.optJSONArray("notes"))) {
            JSONObject excerpt = note.optJSONObject("excerpt");
            boolean underline = note.optBoolean("underline");
            if (!marks(excerpt) || !underline && note.optString("text").isEmpty()) continue;
            JSONObject start = excerpt.optJSONObject("start"), end = excerpt.optJSONObject("end");
            if (start.optInt("block") > index || end.optInt("block") < index) continue;
            int from = start.optInt("block") == index ? start.optInt("offset") - base : 0;
            int to = end.optInt("block") == index ? end.optInt("offset") - base : text.length();
            from = shown(points, Math.max(0, from), true);
            to = shown(points, Math.min(text.length(), to), false);
            if (from < to) out.setSpan(new Line(underline ? underline() : ui.accent, underline ? .15f : .1f),
                from, to, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        }
        if (selection != null && selection[0][0] <= index && index <= selection[1][0]) {
            int from = selection[0][0] == index ? selection[0][1] : 0, to = selection[1][0] == index ? selection[1][1] : text.length();
            out.setSpan(new BackgroundColorSpan(ui.accent & 0x00ffffff | 0x55000000),
                shown(points, from, true), shown(points, to, false), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        }
        if (hit != null && hit[0] == index) {
            out.setSpan(new BackgroundColorSpan(ui.dark ? 0xff6b5a22 : 0xfff6e3a1),
                shown(points, hit[1], true), shown(points, hit[1] + hit[2], false), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        }
        return new Rendered(out, points, level > 0);
    }

    // Where source offset `at` of the block shows, counting the image characters put in before it.
    private static int shown(int[] images, int at, boolean afterImages) {
        int count = 0;
        while (count < images.length && (afterImages ? images[count] <= at : images[count] < at)) count++;
        return at + count;
    }

    private int source(int index, int shown) {
        int[] points = rendered(index).images;
        int count = 0;
        while (count < points.length && points[count] + count < shown) count++;
        return Math.max(0, Math.min(texts[index].length(), shown - count));
    }

    // A book's black or gray text is just its ink; dropping it lets the theme's ink show in dark mode.
    private static boolean isGray(String color) {
        Matcher rgb = RGB.matcher(color);
        if (!rgb.find()) return false;
        int r = Integer.parseInt(rgb.group(1)), g = Integer.parseInt(rgb.group(2)), b = Integer.parseInt(rgb.group(3));
        return Math.max(r, Math.max(g, b)) - Math.min(r, Math.min(g, b)) < 16;
    }

    private static int parseColor(String color) {
        Matcher rgb = RGB.matcher(color);
        if (rgb.find()) return Color.rgb(Integer.parseInt(rgb.group(1)), Integer.parseInt(rgb.group(2)), Integer.parseInt(rgb.group(3)));
        try {
            return Color.parseColor(color);
        } catch (IllegalArgumentException unknown) {
            return 0xff808080;
        }
    }

    private Object[] styleOf(JSONObject span) {
        if (span.optString("tag").equals("a") && span.optJSONObject("target") != null) return new Object[] {new Link(span)};
        return styleOf(span.optString("tag"));
    }

    private Object[] styleOf(String tag) {
        switch (tag) {
            case "em": case "i": case "cite": case "var": return new Object[] {new StyleSpan(Typeface.ITALIC)};
            case "strong": case "b": return new Object[] {new StyleSpan(Typeface.BOLD)};
            case "code": case "kbd": case "samp":
                return new Object[] {new TypefaceSpan("monospace"), new RelativeSizeSpan(.86f), new BackgroundColorSpan(ui.dark ? 0xff34322d : 0xffefebe2)};
            case "sup": return new Object[] {new SuperscriptSpan(), new RelativeSizeSpan(.75f)};
            case "sub": return new Object[] {new SubscriptSpan(), new RelativeSizeSpan(.75f)};
            case "small": return new Object[] {new RelativeSizeSpan(.85f)};
            case "big": return new Object[] {new RelativeSizeSpan(1.2f)};
            case "del": case "s": return new Object[] {new StrikethroughSpan()};
            case "ins": case "u": return new Object[] {new UnderlineSpan()};
            default: return new Object[0];
        }
    }

    // Markdown syntax: kept in the text for offsets, drawn as nothing.
    private static final class Hidden extends ReplacementSpan {
        @Override
        public int getSize(Paint paint, CharSequence text, int start, int end, Paint.FontMetricsInt metrics) {
            if (metrics != null) paint.getFontMetricsInt(metrics);
            return 0;
        }

        @Override
        public void draw(Canvas canvas, CharSequence text, int start, int end, float x, int top, int y, int bottom, Paint paint) {}
    }

    private static final class Line extends UnderlineSpan {
        private final int color;
        private final float thickness;

        Line(int color, float thickness) {
            this.color = color;
            this.thickness = thickness;
        }

        @Override
        public void updateDrawState(TextPaint paint) {
            super.updateDrawState(paint);
            paint.underlineColor = color;
            paint.underlineThickness = Math.max(3, paint.getTextSize() * thickness);
        }
    }

    private final class Link extends ClickableSpan {
        final JSONObject span;

        Link(JSONObject span) {
            this.span = span;
        }

        @Override
        public void onClick(View view) {
            JSONObject target = span.optJSONObject("target");
            String note = span.optString("note", "");
            if (note.isEmpty()) {
                jumpTo(target);
                return;
            }
            ui.show(ui.dialog()
                .setMessage(note)
                .setNegativeButton("关闭", null)
                .setPositiveButton("跳到注释位置", (dialog, which) -> jumpTo(target)));
        }
    }

    // An image on its own line, as wide as the page allows, drawn from books/<id>/<asset>.
    private final class Picture extends ReplacementSpan {
        final int asset, width, height;
        private int shownWidth, shownHeight;

        Picture(int asset, int width, int height) {
            this.asset = asset;
            this.width = Math.max(1, width);
            this.height = Math.max(1, height);
        }

        @Override
        public int getSize(Paint paint, CharSequence text, int start, int end, Paint.FontMetricsInt metrics) {
            int page = list.getWidth() - list.getPaddingLeft() - list.getPaddingRight();
            if (page <= 0) page = getResources().getDisplayMetrics().widthPixels - ui.dp(40);
            shownWidth = Math.min(page, ui.dp(width));
            shownHeight = shownWidth * height / width;
            if (metrics != null) {
                metrics.ascent = metrics.top = -shownHeight;
                metrics.descent = metrics.bottom = 0;
            }
            return page;
        }

        @Override
        public void draw(Canvas canvas, CharSequence text, int start, int end, float x, int top, int y, int bottom, Paint paint) {
            Bitmap bitmap = bitmap(asset, shownWidth);
            if (bitmap == null) return;
            int page = list.getWidth() - list.getPaddingLeft() - list.getPaddingRight();
            int left = Math.round(x) + Math.max(0, (page - shownWidth) / 2);
            canvas.drawBitmap(bitmap, null, new Rect(left, y - shownHeight, left + shownWidth, y), null);
        }
    }

    // shortcut: decodes on the UI thread when an image first shows; move to WORK if scrolling stutters.
    private Bitmap bitmap(int asset, int shownWidth) {
        Bitmap bitmap = bitmaps.get(asset);
        if (bitmap != null) return bitmap;
        File file = new File(store.assets(id), String.valueOf(asset));
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(file.getPath(), options);
        options.inSampleSize = 1;
        while (options.outWidth / (options.inSampleSize * 2) >= shownWidth && shownWidth > 0) options.inSampleSize *= 2;
        options.inJustDecodeBounds = false;
        try {
            bitmap = BitmapFactory.decodeFile(file.getPath(), options);
        } catch (OutOfMemoryError full) {
            bitmap = null;
        }
        if (bitmap != null) bitmaps.put(asset, bitmap);
        return bitmap;
    }

    private void tap(TextView view, int at) {
        if (!(view.getText() instanceof Spanned)) return;
        int index = (int) view.getTag();
        Spanned text = (Spanned) view.getText();
        for (Link link : text.getSpans(at, at, Link.class)) {
            if (text.getSpanStart(link) <= at && at < text.getSpanEnd(link)) {
                link.onClick(view);
                return;
            }
        }
        JSONObject position = Records.position(index, offsets[index] + source(index, at));
        for (JSONObject note : Records.objects(record.optJSONArray("notes"))) {
            JSONObject excerpt = note.optJSONObject("excerpt");
            if (!marks(excerpt) || note.optBoolean("underline") || note.optString("text").isEmpty()) continue;
            if (!Records.precedes(position, excerpt.optJSONObject("start")) && Records.precedes(position, excerpt.optJSONObject("end"))) {
                editNote(excerpt, note);
                return;
            }
        }
    }

    // The selection as an excerpt; paragraphs join with a line break, as the web app's selection text.
    private JSONObject excerpt() {
        if (selection == null) return null;
        int[] from = selection[0], to = selection[1];
        StringBuilder text = new StringBuilder();
        for (int index = from[0]; index <= to[0]; index++) {
            if (index > from[0]) text.append('\n');
            text.append(texts[index], index == from[0] ? from[1] : 0, index == to[0] ? to[1] : texts[index].length());
        }
        String trimmed = text.toString().trim();
        if (trimmed.isEmpty()) return null;
        JSONObject excerpt = new JSONObject();
        Records.put(excerpt, "start", Records.position(from[0], offsets[from[0]] + from[1]));
        Records.put(excerpt, "end", Records.position(to[0], offsets[to[0]] + to[1]));
        Records.put(excerpt, "text", trimmed);
        return excerpt;
    }

    // Records come from other devices too, so an excerpt is checked before it is used.
    private static boolean marks(JSONObject excerpt) {
        return excerpt != null && excerpt.optJSONObject("start") != null && excerpt.optJSONObject("end") != null;
    }

    private List<JSONObject> underlinesIn(JSONObject excerpt) {
        List<JSONObject> found = new ArrayList<>();
        for (JSONObject note : Records.objects(record.optJSONArray("notes"))) {
            JSONObject other = note.optJSONObject("excerpt");
            if (note.optBoolean("underline") && marks(other) &&
                Records.precedes(other.optJSONObject("start"), excerpt.optJSONObject("end")) &&
                Records.precedes(excerpt.optJSONObject("start"), other.optJSONObject("end"))) found.add(note);
        }
        return found;
    }

    private void addNote(JSONObject note) {
        Records.put(note, "id", UUID.randomUUID().toString());
        Records.put(note, "updated", Records.now());
        record.optJSONArray("notes").put(note);
        notesChanged();
    }

    private void removeNotes(List<JSONObject> gone) {
        JSONArray kept = new JSONArray();
        for (JSONObject note : Records.objects(record.optJSONArray("notes"))) {
            if (gone.contains(note)) record.optJSONArray("deleted").put(note.optString("id"));
            else kept.put(note);
        }
        Records.put(record, "notes", kept);
        notesChanged();
    }

    private void notesChanged() {
        selection = null;
        selected();
        save();
        rendered = new Rendered[texts.length];
        adapter.notifyDataSetChanged();
    }

    private void editNote(JSONObject excerpt, JSONObject note) {
        EditText input = new EditText(this);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        input.setMinLines(3);
        input.setGravity(Gravity.TOP | Gravity.START);
        input.setText(note == null ? "" : note.optString("text"));
        input.setHint("写点什么");
        LinearLayout box = new LinearLayout(this);
        box.setPadding(ui.dp(20), ui.dp(8), ui.dp(20), 0);
        box.addView(input, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        AlertDialog.Builder builder = ui.dialog()
            .setMessage("「" + shorten(excerpt.optString("text"), 120) + "」")
            .setView(box)
            .setNegativeButton("取消", null)
            .setPositiveButton("保存", (dialog, which) -> {
                String text = input.getText().toString();
                if (note == null) {
                    if (text.trim().isEmpty()) return;
                    JSONObject created = new JSONObject();
                    Records.put(created, "text", text);
                    Records.put(created, "at", excerpt.optJSONObject("start"));
                    Records.put(created, "excerpt", excerpt);
                    addNote(created);
                } else if (text.trim().isEmpty()) removeNotes(List.of(note));
                else {
                    Records.put(note, "text", text);
                    Records.put(note, "updated", Records.now());
                    notesChanged();
                }
            });
        if (note != null) builder.setNeutralButton("删除", (dialog, which) -> removeNotes(List.of(note)));
        ui.show(builder);
    }

    private static String shorten(String text, int limit) {
        return text.length() <= limit ? text : text.substring(0, limit) + "…";
    }

    // As the web notes panel: rows folded by chapter, a select mode to delete several at once.
    private void showNotes() {
        if (record == null) return;
        if (listedNotes().isEmpty()) {
            ui.toast("还没有笔记或画线。双击文字可以选中。");
            return;
        }
        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        notesBar = new LinearLayout(this);
        notesBar.setGravity(Gravity.CENTER_VERTICAL);
        notesBar.setPadding(ui.dp(20), 0, ui.dp(12), 0);
        panel.addView(notesBar);
        notesBox = new LinearLayout(this);
        notesBox.setOrientation(LinearLayout.VERTICAL);
        notesBox.setPadding(ui.dp(20), 0, ui.dp(20), ui.dp(8));
        ScrollView scroll = new ScrollView(this);
        scroll.addView(notesBox);
        panel.addView(scroll);
        selectedNotes = null;
        notesDialog = ui.show(ui.dialog().setTitle("笔记与画线").setView(panel).setNegativeButton("关闭", null)
            .setOnDismissListener(dialog -> notesDialog = null));
        paintNotes();
    }

    private List<JSONObject> listedNotes() {
        List<JSONObject> notes = new ArrayList<>();
        for (JSONObject note : Records.objects(record.optJSONArray("notes"))) {
            JSONObject excerpt = note.optJSONObject("excerpt");
            if (marks(excerpt) && !note.optBoolean("free") && (note.optBoolean("underline") || !note.optString("text").isEmpty())) notes.add(note);
        }
        notes.sort((left, right) -> {
            JSONObject a = left.optJSONObject("excerpt").optJSONObject("start"), b = right.optJSONObject("excerpt").optJSONObject("start");
            return Records.precedes(a, b) ? -1 : Records.precedes(b, a) ? 1 : 0;
        });
        return notes;
    }

    private void paintNotes() {
        if (notesDialog == null) return;
        List<JSONObject> notes = listedNotes();
        if (notes.isEmpty()) {
            notesDialog.dismiss();
            return;
        }
        notesBar.removeAllViews();
        if (selectedNotes == null) {
            notesBar.addView(ui.text("共 " + notes.size() + " 条", 13, ui.ink2), new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
            notesBar.addView(rowButton("多选", view -> {
                selectedNotes = new HashSet<>();
                paintNotes();
            }));
        } else {
            selectedNotes.retainAll(ids(notes));
            int count = selectedNotes.size();
            notesBar.addView(ui.text("已选 " + count + " 条", 13, ui.ink2), new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
            notesBar.addView(rowButton(count == notes.size() ? "全不选" : "全选", view -> {
                if (selectedNotes.size() == notes.size()) selectedNotes.clear();
                else selectedNotes.addAll(ids(notes));
                paintNotes();
            }));
            Button delete = rowButton("删除", view -> ui.show(ui.dialog()
                .setMessage("删除所选的 " + count + " 条记录？")
                .setNegativeButton("取消", null)
                .setPositiveButton("删除", (dialog, which) -> {
                    List<JSONObject> gone = new ArrayList<>();
                    for (JSONObject note : notes) if (selectedNotes.contains(note.optString("id"))) gone.add(note);
                    selectedNotes = null;
                    removeNotes(gone);
                    paintNotes();
                })));
            delete.setEnabled(count > 0);
            if (count > 0) delete.setTextColor(ui.dark ? 0xffe5877c : 0xffb3261e);
            else delete.setTextColor(ui.ink2);
            notesBar.addView(delete);
            notesBar.addView(rowButton("取消", view -> {
                selectedNotes = null;
                paintNotes();
            }));
        }

        notesBox.removeAllViews();
        String group = null;
        boolean open = true;
        for (int index = 0; index < notes.size(); index++) {
            JSONObject note = notes.get(index);
            String title = noteGroup(note.optJSONObject("excerpt").optJSONObject("start"));
            if (!title.equals(group)) {
                group = title;
                open = title.isEmpty() || openGroups.contains(title);
                if (!title.isEmpty()) {
                    int size = 0;
                    while (index + size < notes.size() && title.equals(noteGroup(notes.get(index + size).optJSONObject("excerpt").optJSONObject("start")))) size++;
                    notesBox.addView(groupHeader(title, size, open));
                }
            }
            if (open) notesBox.addView(noteRow(note));
        }
    }

    private static Set<String> ids(List<JSONObject> notes) {
        Set<String> ids = new HashSet<>();
        for (JSONObject note : notes) ids.add(note.optString("id"));
        return ids;
    }

    private View groupHeader(String title, int size, boolean open) {
        LinearLayout header = new LinearLayout(this);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(0, ui.dp(12), 0, ui.dp(12));
        TextView name = ui.text((open ? "▾ " : "▸ ") + title, 15, ui.ink);
        name.setTypeface(Typeface.create(Typeface.SERIF, Typeface.BOLD));
        header.addView(name, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
        header.addView(ui.text(String.valueOf(size), 13, ui.ink2));
        header.setBackground(new RippleDrawable(ColorStateList.valueOf(ui.line), null, new ColorDrawable(0xff000000)));
        header.setOnClickListener(view -> {
            if (!openGroups.remove(title)) openGroups.add(title);
            paintNotes();
        });
        return withRule(header);
    }

    private View noteRow(JSONObject note) {
        boolean underline = note.optBoolean("underline");
        JSONObject excerpt = note.optJSONObject("excerpt");
        String id = note.optString("id");
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.VERTICAL);
        row.setPadding(groupIndent(note), ui.dp(12), 0, ui.dp(4));

        LinearLayout quote = new LinearLayout(this);
        View bar = new View(this);
        bar.setBackgroundColor(underline ? underline() : ui.accent);
        quote.addView(bar, new LinearLayout.LayoutParams(ui.dp(2), LinearLayout.LayoutParams.MATCH_PARENT));
        TextView text = ui.text(shorten(excerpt.optString("text"), 300), 15, ui.ink);
        text.setTypeface(Typeface.SERIF);
        text.setLineSpacing(0, 1.4f);
        text.setPadding(ui.dp(10), 0, 0, 0);
        quote.addView(text, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
        row.addView(quote);
        if (!underline) {
            TextView words = ui.text(note.optString("text"), 14, ui.ink2);
            words.setLineSpacing(0, 1.3f);
            words.setPadding(0, ui.dp(6), 0, 0);
            row.addView(words);
        }

        LinearLayout actions = new LinearLayout(this);
        actions.setGravity(Gravity.CENTER_VERTICAL);
        actions.setMinimumHeight(ui.dp(40));
        actions.addView(ui.text(underline ? "画线" : "笔记", 12, ui.ink2), new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
        if (selectedNotes != null) {
            CheckBox check = new CheckBox(this);
            check.setChecked(selectedNotes.contains(id));
            check.setClickable(false);
            check.setButtonTintList(ColorStateList.valueOf(ui.accent));
            actions.addView(check);
        } else {
            if (!underline) actions.addView(rowButton("编辑", view -> {
                notesDialog.dismiss();
                jump(excerpt.optJSONObject("start").optInt("block"));
                editNote(excerpt, note);
            }));
            actions.addView(rowButton("删除", view -> ui.show(ui.dialog()
                .setMessage(underline ? "删除这条画线？" : "删除这条笔记？")
                .setNegativeButton("取消", null)
                .setPositiveButton("删除", (dialog, which) -> {
                    removeNotes(List.of(note));
                    paintNotes();
                }))));
        }
        row.addView(actions);

        // In select mode a tap picks the row; otherwise it opens the book there.
        row.setOnClickListener(view -> {
            if (selectedNotes != null) {
                if (!selectedNotes.remove(id)) selectedNotes.add(id);
                paintNotes();
                return;
            }
            notesDialog.dismiss();
            jump(excerpt.optJSONObject("start").optInt("block"));
        });
        row.setBackground(new RippleDrawable(ColorStateList.valueOf(ui.line), null, new ColorDrawable(0xff000000)));
        return withRule(row);
    }

    private int groupIndent(JSONObject note) {
        return noteGroup(note.optJSONObject("excerpt").optJSONObject("start")).isEmpty() ? 0 : ui.dp(14);
    }

    private View withRule(View view) {
        LinearLayout wrap = new LinearLayout(this);
        wrap.setOrientation(LinearLayout.VERTICAL);
        wrap.addView(view);
        View rule = new View(this);
        rule.setBackgroundColor(ui.line);
        wrap.addView(rule, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 1));
        return wrap;
    }

    private Button rowButton(String text, View.OnClickListener click) {
        Button button = barButton(text, click);
        button.setTextSize(13);
        button.setTextColor(ui.accent);
        button.setBackground(null);
        return button;
    }

    // As noteGroup in src/main.ts: the chapter title, or the nearest markdown heading above.
    private String noteGroup(JSONObject position) {
        if (chapters.length > 0) {
            int chapter = 0;
            while (chapter + 1 < chapters.length && chapters[chapter + 1] <= position.optInt("offset")) chapter++;
            String title = epub.optJSONArray("chapters").optJSONObject(chapter).optString("title").trim();
            return title.isEmpty() ? "第 " + (chapter + 1) + " 章" : title;
        }
        if (!markdown) return "";
        for (int index = clamp(position.optInt("block")); index >= 0; index--) {
            Matcher heading = HEADING.matcher(texts[index]);
            if (heading.find()) return texts[index].substring(heading.end()).replaceAll("[ \\t]+#+[ \\t]*$", "").trim();
        }
        return "";
    }

    private void showToc() {
        List<JSONObject> entries = Records.objects(epub.optJSONArray("toc"));
        String[] labels = new String[entries.size()];
        for (int index = 0; index < labels.length; index++) {
            JSONObject entry = entries.get(index);
            labels[index] = "　".repeat(Math.max(0, Math.min(5, entry.optInt("depth")))) + entry.optString("title");
        }
        ui.show(ui.dialog().setTitle("目录").setItems(labels, (dialog, which) -> jumpTo(entries.get(which).optJSONObject("target"))));
    }

    // {chapter, anchor?} to the block holding it.
    private void jumpTo(JSONObject target) {
        if (target == null || epub == null) return;
        JSONObject chapter = Records.objects(epub.optJSONArray("chapters")).get(Math.max(0, Math.min(chapters.length - 1, target.optInt("chapter"))));
        int offset = chapter.optInt("offset");
        String anchor = target.optString("anchor", "");
        JSONArray anchors = chapter.optJSONArray("anchors");
        for (int index = 0; !anchor.isEmpty() && anchors != null && index < anchors.length(); index++) {
            JSONArray entry = anchors.optJSONArray(index);
            if (entry != null && anchor.equals(entry.optString(0))) {
                offset = entry.optInt(1);
                break;
            }
        }
        jump(blockAt(offset));
    }

    private void jump(int block) {
        if (hit != null) {
            rendered[hit[0]] = null;
            hit = null;
            adapter.notifyDataSetChanged();
        }
        View top = list.getChildAt(0);
        returns.push(new int[] {list.getFirstVisiblePosition(), top == null ? 0 : top.getTop()});
        back.setVisibility(View.VISIBLE);
        list.setSelection(clamp(block));
        checkpoint(clamp(block));
    }

    private void goBack() {
        int[] place = returns.pop();
        back.setVisibility(returns.isEmpty() ? View.GONE : View.VISIBLE);
        list.setSelectionFromTop(clamp(place[0]), place[1]);
        checkpoint(clamp(place[0]));
    }

    @Override
    public void onBackPressed() {
        if (selection != null) select(null);
        // Only the reader toolbar returns to a saved reading position.
        else if (returns.isEmpty()) super.onBackPressed();
    }

    private int underline() {
        return underlineColor != 0 ? underlineColor : ui.dark ? 0xff6b9bff : 0xff2563eb;
    }

    // Font files are large and the phone has hundreds: each is read once, off the main thread.
    private static final Map<String, Typeface> TYPEFACES = new HashMap<>();
    private static List<String[]> fontList;

    // "serif", "sans", "kai", "system", or a font file as "path#ttcIndex": 宋体, 黑体, 楷体, 本机字体 and 其他字体.
    private static synchronized Typeface typeface(String name) {
        Typeface known = TYPEFACES.get(name);
        if (known == null) TYPEFACES.put(name, known = load(name));
        return known;
    }

    private static Typeface load(String name) {
        if (name.equals("sans")) return Typeface.SANS_SERIF;
        if (name.equals("system")) return Typeface.DEFAULT;
        if (name.equals("kai")) {
            for (String[] font : systemFonts()) {
                if (font[0].matches("(?i).*kai.*")) return typeface(font[1]);
            }
            return Typeface.SERIF;
        }
        int hash = name.lastIndexOf('#');
        if (hash < 0) return Typeface.SERIF;
        try {
            Typeface font = new Typeface.Builder(new File(name.substring(0, hash))).setTtcIndex(Integer.parseInt(name.substring(hash + 1))).build();
            return font != null ? font : Typeface.SERIF;
        } catch (RuntimeException gone) {
            return Typeface.SERIF;
        }
    }

    // The phone's regular upright fonts as {label, "path#ttcIndex"}, sorted by label.
    private static synchronized List<String[]> systemFonts() {
        if (fontList != null) return fontList;
        Map<String, String[]> fonts = new java.util.TreeMap<>();
        for (android.graphics.fonts.Font font : android.graphics.fonts.SystemFonts.getAvailableFonts()) {
            File file = font.getFile();
            if (file == null || font.getStyle().getWeight() != 400 || font.getStyle().getSlant() != android.graphics.fonts.FontStyle.FONT_SLANT_UPRIGHT) continue;
            String label = file.getName().replaceFirst("\\.[^.]+$", "").replaceFirst("-Regular$", "") + (font.getTtcIndex() > 0 ? " " + (font.getTtcIndex() + 1) : "");
            fonts.putIfAbsent(label, new String[] {label, file.getPath() + "#" + font.getTtcIndex()});
        }
        return fontList = new ArrayList<>(fonts.values());
    }

    // 阅读设置, as the settings panel in index.html.
    private void showSettings() {
        if (adapter == null) return;
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(ui.dp(20), ui.dp(12), ui.dp(20), ui.dp(8));
        AlertDialog[] dialog = new AlertDialog[1];

        JSONObject position = record.optJSONObject("position");
        int block = position == null ? 0 : clamp(position.optInt("block"));
        int percent = chapters.length > 0 && texts.length == 1 && texts[0].isEmpty()
            ? Math.round((position == null ? 1 : position.optInt("chapter") + 1) * 100f / chapters.length)
            : Math.min(100, Math.round((block + 1) * 100f / texts.length));
        String chapter = position == null || !position.has("chapter") || epub == null ? ""
            : Records.objects(epub.optJSONArray("chapters")).get(Math.max(0, Math.min(chapters.length - 1, position.optInt("chapter")))).optString("title").trim();
        box.addView(ui.text("约 " + percent + "% · " + (chapter.isEmpty() ? "第 " + (block + 1) + " 段" : chapter), 14, ui.ink2));

        TextView size = ui.text(String.valueOf(fontSize), 15, ui.ink);
        size.setGravity(Gravity.CENTER);
        LinearLayout sizes = settingRow(box, "字号");
        sizes.addView(barButton("A−", view -> {
            resize(-2);
            size.setText(String.valueOf(fontSize));
        }), new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
        sizes.addView(size, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 1));
        sizes.addView(barButton("A+", view -> {
            resize(2);
            size.setText(String.valueOf(fontSize));
        }), new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));

        String[] themes = {"", "light", "dark"};
        choices(box, "外观", new String[] {"跟随系统", "浅色", "深色"},
            java.util.Arrays.asList(themes).indexOf(store.prefs.getString("theme", "")), which -> {
                // Applied when 完成 closes the dialog: the colors change by redrawing the page.
                store.prefs.edit().putString("theme", themes[which]).apply();
            });

        float[] spacings = {1.5f, 1.85f, 2.2f, 2.5f};
        int spacing = 1;
        for (int index = 0; index < spacings.length; index++) if (spacings[index] == lineHeight) spacing = index;
        choices(box, "行间距", new String[] {"紧凑", "标准", "宽松", "更宽松"}, spacing, which -> {
            lineHeight = spacings[which];
            store.prefs.edit().putFloat("lineSpacing", lineHeight).apply();
            restyle();
        });

        // 本机字体 is the font the phone itself shows text in; 其他字体 lists 宋体, 黑体, 楷体, then every font file on the phone.
        Button[] local = new Button[2];
        java.util.function.IntConsumer[] markFont = new java.util.function.IntConsumer[1];
        markFont[0] = choices(box, "字体", new String[] {"本机字体", chosenFont()},
            store.prefs.getString("readingFont", "serif").equals("system") ? 0 : 1, which -> {
                if (which == 0) {
                    pickFont("system");
                    local[1].setText("其他字体…");
                    return true;
                }
                local[1].setText("正在读取…");
                new Thread(() -> {
                    List<String[]> found = new ArrayList<>(List.of(new String[] {"宋体", "serif"}, new String[] {"黑体", "sans"}, new String[] {"楷体", "kai"}));
                    found.addAll(systemFonts());
                    Ui.MAIN.post(() -> {
                        if (isDestroyed()) return;
                        local[1].setText(chosenFont());
                        String[] labels = new String[found.size()];
                        for (int index = 0; index < labels.length; index++) labels[index] = found.get(index)[0];
                        ui.show(ui.dialog().setTitle("其他字体").setItems(labels, (picked, index) -> {
                            pickFont(found.get(index)[1]);
                            local[1].setText(labels[index]);
                            markFont[0].accept(1);
                        }));
                    });
                }).start();
                return false;
            }, local);

        int[] colors = {0, 0xffdc2626, 0xffd97706, 0xff16a34a, 0xff7c3aed, 0xff26251f};
        LinearLayout swatches = settingRow(box, "下划线颜色");
        List<View> marks = new ArrayList<>();
        for (int color : colors) {
            View swatch = new View(this);
            int shown = color == 0 ? (ui.dark ? 0xff6b9bff : 0xff2563eb) : color;
            swatch.setOnClickListener(view -> {
                underlineColor = color;
                store.prefs.edit().putInt("underlineColor", color).apply();
                for (View each : marks) each.setForeground(null);
                view.setForeground(stroke(ui.ink));
                restyle();
            });
            swatch.setBackground(new android.graphics.drawable.InsetDrawable(new ColorDrawable(shown), ui.dp(6)));
            if (color == underlineColor) swatch.setForeground(stroke(ui.ink));
            marks.add(swatch);
            swatches.addView(swatch, new LinearLayout.LayoutParams(0, ui.dp(40), 1));
        }

        int[] widths = {48, 60, 70, 88};
        int width = 2;
        for (int index = 0; index < widths.length; index++) if (widths[index] == readingWidth) width = index;
        choices(box, "阅读区宽度", new String[] {"窄", "适中", "标准", "宽"}, width, which -> {
            readingWidth = widths[which];
            store.prefs.edit().putInt("readingWidth", readingWidth).apply();
            list.requestLayout();
        });

        LinearLayout search = settingRow(box, "文内搜索");
        EditText query = new EditText(this);
        query.setHint("在文档中搜索");
        query.setSingleLine();
        query.setTextSize(15);
        search.addView(query, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
        LinearLayout results = new LinearLayout(this);
        results.setOrientation(LinearLayout.VERTICAL);
        search.addView(barButton("搜索", view -> {
            results.removeAllViews();
            List<int[]> hits = search(query.getText().toString());
            if (hits.isEmpty() && !query.getText().toString().trim().isEmpty()) results.addView(ui.text("没有找到。", 14, ui.ink2));
            for (int[] found : hits) {
                String text = texts[found[0]];
                TextView row = ui.text("第 " + (found[0] + 1) + " 段 · " + text.substring(Math.max(0, found[1] - 24), Math.min(text.length(), found[1] + found[2] + 45)), 14, ui.ink);
                row.setMaxLines(2);
                row.setEllipsize(TextUtils.TruncateAt.END);
                row.setPadding(0, ui.dp(8), 0, ui.dp(8));
                row.setBackground(new RippleDrawable(ColorStateList.valueOf(ui.line), null, new ColorDrawable(0xff000000)));
                row.setOnClickListener(clicked -> {
                    dialog[0].dismiss();
                    jump(found[0]);
                    // shortcut: scrolls to the paragraph's top; a hit deep in a long paragraph needs a short scroll.
                    hit = found;
                    rendered[found[0]] = null;
                    adapter.notifyDataSetChanged();
                });
                results.addView(row);
            }
        }));
        box.addView(results);

        ScrollView scroll = new ScrollView(this);
        scroll.addView(box);
        dialog[0] = ui.show(ui.dialog().setTitle("阅读设置").setView(scroll).setPositiveButton("完成", null)
            .setOnDismissListener(closed -> {
                if (!isFinishing() && !isChangingConfigurations() && Ui.wantsDark(this) != ui.dark) recreate();
            }));
        dialog[0].setCanceledOnTouchOutside(false);
    }

    // As search in src/document.ts: literal, ignoring case, at most 100 hits as {block, start, length}.
    private List<int[]> search(String query) {
        List<int[]> hits = new ArrayList<>();
        if (query.trim().isEmpty()) return hits;
        Pattern pattern = Pattern.compile(Pattern.quote(query), Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);
        for (int block = 0; block < texts.length; block++) {
            Matcher match = pattern.matcher(texts[block]);
            while (match.find()) {
                hits.add(new int[] {block, match.start(), match.end() - match.start()});
                if (hits.size() == 100) return hits;
            }
        }
        return hits;
    }

    private String chosenFont() {
        String font = store.prefs.getString("readingFont", "serif");
        switch (font) {
            case "serif": return "宋体";
            case "sans": return "黑体";
            case "kai": return "楷体";
            case "system": return "其他字体…";
            default: return font.replaceFirst("^.*/", "").replaceFirst("\\.[^.]+#.*$", "").replaceFirst("-Regular$", "");
        }
    }

    // Not on Ui.WORK: a sync waiting on the network there would hold the font back.
    private void pickFont(String name) {
        store.prefs.edit().putString("readingFont", name).apply();
        new Thread(() -> {
            Typeface face = typeface(name);
            Ui.MAIN.post(() -> {
                if (isDestroyed() || !name.equals(store.prefs.getString("readingFont", ""))) return;
                typeface = face;
                restyle();
            });
        }).start();
    }

    // The block under a point in the list, or the nearest one above or below it.
    private TextView blockAt(float x, float y) {
        TextView found = null;
        for (int index = 0; index < list.getChildCount(); index++) {
            View child = list.getChildAt(index);
            if (!(child instanceof TextView)) continue;
            if (found == null || child.getTop() <= y) found = (TextView) child;
            if (y < child.getBottom()) break;
        }
        return found;
    }

    // {block, source offset} under a point in the list.
    private int[] pointAt(float x, float y) {
        TextView view = blockAt(x, y);
        if (view == null) return null;
        int index = (int) view.getTag();
        return new int[] {index, source(index, view.getOffsetForPosition(x - view.getLeft(), y - view.getTop()))};
    }

    private void selectWord(float x, float y) {
        int[] at = pointAt(x, y);
        if (at == null || texts[at[0]].isEmpty()) return;
        String text = texts[at[0]];
        int offset = Math.min(at[1], text.length() - 1);
        android.icu.text.BreakIterator words = android.icu.text.BreakIterator.getWordInstance(java.util.Locale.CHINESE);
        words.setText(text);
        int end = words.following(offset), start = words.previous();
        if (start < 0 || end <= start || text.substring(start, end).trim().isEmpty()) {
            start = offset;
            end = offset + 1;
        }
        list.performHapticFeedback(android.view.HapticFeedbackConstants.LONG_PRESS);
        select(new int[][] {{at[0], start}, {at[0], end}});
    }

    // Sets the selection (null clears it) and redraws only the blocks it covered or covers.
    private void select(int[][] next) {
        int[][] old = selection;
        selection = next;
        int low = Integer.MAX_VALUE, high = -1;
        for (int[][] range : new int[][][] {old, next}) {
            if (range == null) continue;
            low = Math.min(low, range[0][0]);
            high = Math.max(high, range[1][0]);
        }
        for (int index = low; index <= high; index++) rendered[index] = null;
        for (int index = 0; index < list.getChildCount(); index++) {
            View child = list.getChildAt(index);
            if (child instanceof TextView && (int) child.getTag() >= low && (int) child.getTag() <= high) bind((TextView) child, (int) child.getTag());
        }
        selected();
    }

    private void selected() {
        selectionBar.setVisibility(selection == null ? View.GONE : View.VISIBLE);
        JSONObject excerpt = excerpt();
        eraseButton.setVisibility(excerpt != null && !underlinesIn(excerpt).isEmpty() ? View.VISIBLE : View.GONE);
        placeHandles();
    }

    private void act(int action) {
        int[][] current = selection;
        JSONObject excerpt = excerpt();
        select(null);
        if (excerpt == null) return;
        if (action == NOTE) editNote(excerpt, null);
        else if (action == VOCAB) addVocab(excerpt, current);
        else if (action == UNDERLINE) {
            JSONObject note = new JSONObject();
            Records.put(note, "text", "");
            Records.put(note, "at", excerpt.optJSONObject("start"));
            Records.put(note, "excerpt", excerpt);
            Records.put(note, "underline", true);
            addNote(note);
        } else if (action == ERASE) removeNotes(underlinesIn(excerpt));
        else {
            ((android.content.ClipboardManager) getSystemService(CLIPBOARD_SERVICE))
                .setPrimaryClip(android.content.ClipData.newPlainText("阅迹", excerpt.optString("text")));
        }
    }

    private void addVocab(JSONObject excerpt, int[][] range) {
        int blockIndex = range != null ? range[0][0] : 0;
        int startOff = range != null ? range[0][1] : 0;
        int endOff = (range != null && range[1][0] == blockIndex) ? range[1][1]
            : (blockIndex >= 0 && blockIndex < texts.length ? texts[blockIndex].length() : startOff);
        String paragraph = (blockIndex >= 0 && blockIndex < texts.length) ? texts[blockIndex] : "";
        String context = Vocab.extractContextSentence(paragraph, startOff, endOff, 280);
        String initialTerm = excerpt.optString("text").trim();
        int docStart = (blockIndex >= 0 && blockIndex < offsets.length) ? offsets[blockIndex] + startOff : 0;
        int docEnd = (range != null && range[1][0] >= 0 && range[1][0] < offsets.length)
            ? offsets[range[1][0]] + range[1][1] : docStart + initialTerm.length();

        LinearLayout form = new LinearLayout(this);
        form.setOrientation(LinearLayout.VERTICAL);
        form.setPadding(ui.dp(20), ui.dp(8), ui.dp(20), 0);
        EditText termInput = new EditText(this);
        termInput.setHint("单词 / 词组 / 句子");
        termInput.setText(initialTerm);
        EditText defInput = new EditText(this);
        defInput.setHint("释义（可留空）");
        defInput.setMinLines(2);
        defInput.setGravity(Gravity.TOP | Gravity.START);
        EditText ctxInput = new EditText(this);
        ctxInput.setHint("上下文例句");
        ctxInput.setMinLines(2);
        ctxInput.setGravity(Gravity.TOP | Gravity.START);
        ctxInput.setText(context);
        form.addView(termInput);
        form.addView(defInput);
        form.addView(ctxInput);
        ui.dialog()
            .setTitle("加入单词本")
            .setView(form)
            .setPositiveButton("保存", (dialog, which) -> {
                String term = termInput.getText().toString().trim();
                if (term.isEmpty()) return;
                JSONObject entry = new JSONObject();
                Records.put(entry, "bookId", id);
                Records.put(entry, "bookTitle", title != null ? title.getText().toString() : id);
                Records.put(entry, "blockIndex", blockIndex);
                Records.put(entry, "startOffset", startOff);
                Records.put(entry, "endOffset", Math.max(startOff, endOff));
                Records.put(entry, "docStart", docStart);
                Records.put(entry, "docEnd", Math.max(docStart, docEnd));
                Records.put(entry, "chapter", -1);
                Records.put(entry, "term", term);
                Records.put(entry, "definition", defInput.getText().toString());
                Records.put(entry, "context", ctxInput.getText().toString());
                Records.put(entry, "mastered", false);
                Ui.WORK.execute(() -> {
                    try {
                        store.saveVocab(Vocab.addOrReplace(store.readVocab(), entry));
                        sync.syncVocabAsync(null);
                    } catch (Exception ignored) {}
                });
            })
            .setNegativeButton("取消", null)
            .show();
    }

    // Puts each handle under its end of the selection, or hides it while that end is off screen.
    private void placeHandles() {
        if (startHandle == null) return;
        startHandle.place(selection == null ? null : selection[0]);
        endHandle.place(selection == null ? null : selection[1]);
    }

    // A selection end the finger drags: a line down the text's height and a square below it.
    private final class Handle extends View {
        final boolean start;
        private final Paint paint = new Paint();
        private float lineHeight;
        private float lastX, lastY;
        // Scrolls the list while the finger rests near its top or bottom edge.
        private final Runnable edge = new Runnable() {
            @Override
            public void run() {
                int band = ui.dp(48), step = lastY < band ? -ui.dp(10) : lastY > list.getHeight() - band ? ui.dp(10) : 0;
                if (step == 0) return;
                list.scrollListBy(step);
                drag(lastX, lastY);
                postOnAnimation(this);
            }
        };

        Handle(boolean start) {
            super(ReaderActivity.this);
            this.start = start;
            paint.setColor(ui.accent);
            setVisibility(View.GONE);
        }

        void place(int[] end) {
            TextView view = null;
            for (int index = 0; end != null && index < list.getChildCount(); index++) {
                View child = list.getChildAt(index);
                if (child instanceof TextView && (int) child.getTag() == end[0]) view = (TextView) child;
            }
            android.text.Layout layout = view == null ? null : view.getLayout();
            if (layout == null) {
                setVisibility(View.GONE);
                return;
            }
            int at = shown(rendered(end[0]).images, end[1], start);
            int line = layout.getLineForOffset(at);
            float x = layout.getPrimaryHorizontal(at);
            // An end at a wrap belongs to the line it ends, not the next one.
            if (!start && line > 0 && at > 0 && layout.getLineStart(line) == at) x = layout.getLineRight(--line);
            float top = view.getTop() + view.getTotalPaddingTop() + layout.getLineTop(line);
            float bottom = view.getTop() + view.getTotalPaddingTop() + layout.getLineBaseline(line) + view.getPaint().descent();
            float height = bottom - top;
            if (height != lineHeight) {
                lineHeight = height;
                android.widget.FrameLayout.LayoutParams params = (android.widget.FrameLayout.LayoutParams) getLayoutParams();
                params.height = Math.round(height) + ui.dp(16);
                setLayoutParams(params);
            }
            setTranslationX(view.getLeft() + view.getTotalPaddingLeft() + x - getWidth() / 2f);
            setTranslationY(top);
            if (getVisibility() != View.VISIBLE) setVisibility(View.VISIBLE);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            float middle = getWidth() / 2f;
            canvas.drawRect(middle - ui.dp(1), 0, middle + ui.dp(1), lineHeight, paint);
            canvas.drawRect(middle - ui.dp(7), lineHeight, middle + ui.dp(7), lineHeight + ui.dp(14), paint);
        }

        @Override
        public boolean onTouchEvent(MotionEvent event) {
            // The square sits below the text, so the finger aims at the text above it.
            lastX = event.getX() + getTranslationX();
            lastY = event.getY() + getTranslationY() - ui.dp(16) - lineHeight / 2;
            switch (event.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    getParent().requestDisallowInterceptTouchEvent(true);
                    return true;
                case MotionEvent.ACTION_MOVE:
                    drag(lastX, lastY);
                    removeCallbacks(edge);
                    postOnAnimation(edge);
                    return true;
                default:
                    removeCallbacks(edge);
                    return true;
            }
        }

        private void drag(float x, float y) {
            int[] at = pointAt(x, y);
            if (at == null || selection == null) return;
            int[] other = start ? selection[1] : selection[0];
            // A handle stops at the other one, so the selection is never empty or reversed.
            boolean before = at[0] < other[0] || at[0] == other[0] && at[1] < other[1];
            if (before != start || at[0] == other[0] && at[1] == other[1]) return;
            select(start ? new int[][] {at, other} : new int[][] {other, at});
        }
    }

    // Redraws the blocks after a setting change, keeping the place.
    private void restyle() {
        View top = list.getChildAt(0);
        int first = list.getFirstVisiblePosition(), offset = top == null ? 0 : top.getTop();
        rendered = new Rendered[texts.length];
        adapter.notifyDataSetChanged();
        list.setSelectionFromTop(first, offset);
    }

    private android.graphics.drawable.Drawable stroke(int color) {
        android.graphics.drawable.GradientDrawable frame = new android.graphics.drawable.GradientDrawable();
        frame.setStroke(ui.dp(2), color);
        return frame;
    }

    // A labeled row; its controls go in the returned line.
    private LinearLayout settingRow(LinearLayout box, String label) {
        TextView name = ui.text(label, 14, ui.ink2);
        name.setPadding(0, ui.dp(14), 0, ui.dp(6));
        box.addView(name);
        LinearLayout row = new LinearLayout(this);
        row.setGravity(Gravity.CENTER_VERTICAL);
        box.addView(row);
        return row;
    }

    private void choices(LinearLayout box, String label, String[] names, int selected, java.util.function.IntConsumer pick) {
        choices(box, label, names, selected, which -> {
            pick.accept(which);
            return true;
        }, new Button[names.length]);
    }

    // Buttons for one choice, the chosen one filled; `pick` returns false to keep the old one marked.
    // The buttons go in `out`; the returned function marks one as chosen.
    private java.util.function.IntConsumer choices(LinearLayout box, String label, String[] names, int selected, java.util.function.IntPredicate pick, Button[] out) {
        LinearLayout row = settingRow(box, label);
        List<Button> buttons = new ArrayList<>();
        for (int index = 0; index < names.length; index++) {
            Button button = ui.button(names[index], false);
            button.setPadding(ui.dp(4), 0, ui.dp(4), 0);
            button.setMinWidth(0);
            button.setMinimumWidth(0);
            button.setSingleLine();
            button.setEllipsize(TextUtils.TruncateAt.END);
            buttons.add(button);
            out[index] = button;
            LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1);
            if (index > 0) params.leftMargin = ui.dp(6);
            row.addView(button, params);
        }
        java.util.function.IntConsumer mark = chosen -> {
            for (int index = 0; index < buttons.size(); index++) {
                Button button = buttons.get(index);
                boolean on = index == chosen;
                button.setTextColor(on ? ui.onAccent : ui.ink);
                button.setBackground(new RippleDrawable(ColorStateList.valueOf(ui.line), new ColorDrawable(on ? ui.accent : ui.surface), new ColorDrawable(0xff000000)));
            }
        };
        for (int index = 0; index < buttons.size(); index++) {
            int which = index;
            buttons.get(index).setOnClickListener(view -> {
                if (pick.test(which)) mark.accept(which);
            });
        }
        mark.accept(selected);
        return mark;
    }

    private void resize(int delta) {
        if (adapter == null) return;
        int first = list.getFirstVisiblePosition();
        fontSize = Math.max(14, Math.min(36, fontSize + delta));
        store.prefs.edit().putInt("fontSize", fontSize).apply();
        adapter.notifyDataSetChanged();
        list.setSelection(first);
    }

    @Override
    public boolean dispatchTouchEvent(MotionEvent event) {
        input();
        return super.dispatchTouchEvent(event);
    }

    private void input() {
        if (record == null) return;
        lastInput = System.currentTimeMillis();
        if (session == null) {
            JSONObject position = record.optJSONObject("position");
            session = new JSONObject();
            Records.put(session, "start", Records.now());
            Records.put(session, "end", JSONObject.NULL);
            Records.put(session, "from", position);
            Records.put(session, "to", position);
            record.optJSONArray("sessions").put(session);
        }
        Ui.MAIN.removeCallbacks(idle);
        Ui.MAIN.postDelayed(idle, IDLE);
    }

    private static boolean qualifies(JSONObject session) {
        String end = Records.end(session);
        return (end == null ? System.currentTimeMillis() : Records.millis(end)) - Records.millis(session.optString("start")) >= QUALIFY;
    }

    // Without input, the end is capped at two idle minutes, as in src/main.ts.
    private void endSession(long end) {
        Ui.MAIN.removeCallbacks(idle);
        if (record == null) return;
        checkpoint(list.getFirstVisiblePosition());
        if (session == null) return;
        Records.put(session, "end", Records.time(Math.min(System.currentTimeMillis(), end)));
        if (!qualifies(session)) Records.put(record, "sessions", without(record.optJSONArray("sessions"), session.optString("start")));
        session = null;
        save();
    }

    private static JSONArray without(JSONArray sessions, String start) {
        JSONArray kept = new JSONArray();
        for (JSONObject item : Records.objects(sessions)) if (!item.optString("start").equals(start)) kept.put(item);
        return kept;
    }

    private void checkpoint(int block) {
        if (record == null) return;
        block = clamp(block);
        JSONObject position = Records.position(block, offsets[block]);
        if (chapters.length > 0) {
            int chapter = 0;
            while (chapter + 1 < chapters.length && chapters[chapter + 1] <= offsets[block]) chapter++;
            Records.put(position, "chapter", chapter);
        }
        JSONObject old = record.optJSONObject("position");
        // Only a real move counts, so opening a book does not make it the latest read.
        if (old.optInt("block") != block || old.optInt("offset") != offsets[block]) {
            Records.put(record, "positionAt", Records.now());
            saveLast();
        }
        Records.put(record, "position", position);
        if (session != null) Records.put(session, "to", position);
        save();
    }

    private void saveLast() {
        JSONObject last = new JSONObject();
        Records.put(last, "id", id);
        Records.put(last, "at", Records.now());
        store.saveLast(last);
    }

    // Writes and sync merges go through the one WORK thread, so the file never tears.
    private void save() {
        String text = (session != null && !qualifies(session)
            ? copyWithout(session.optString("start")) : record).toString();
        Ui.WORK.execute(() -> {
            try {
                Store.write(store.record(id), text);
            } catch (IOException full) {
                Ui.MAIN.post(() -> ui.toast("手机上保存失败。"));
            }
        });
    }

    private JSONObject copyWithout(String start) {
        try {
            JSONObject copy = new JSONObject(record.toString());
            copy.put("sessions", without(copy.optJSONArray("sessions"), start));
            return copy;
        } catch (JSONException impossible) {
            throw new IllegalArgumentException(impossible);
        }
    }

    // Picks up what other devices did while this one was away; failures just mean not at home.
    private void catchUp() {
        sync.syncReading(id, false, synced -> {
            if (isDestroyed()) return;
            boolean moved = synced.optString("positionAt").compareTo(record.optString("positionAt")) > 0;
            record = Records.merge(record, synced);
            if (session != null) {
                JSONObject same = null;
                for (JSONObject item : Records.objects(record.optJSONArray("sessions"))) {
                    if (item.optString("start").equals(session.optString("start"))) same = item;
                }
                if (same != null) session = same;
                else record.optJSONArray("sessions").put(session);
            }
            rendered = new Rendered[texts.length];
            adapter.notifyDataSetChanged();
            if (moved) list.setSelection(clamp(record.optJSONObject("position").optInt("block")));
        });
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (record != null) catchUp();
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (record == null) return;
        endSession(lastInput + IDLE);
        sync.syncReading(id, true, null);
    }
}
