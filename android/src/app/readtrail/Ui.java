package app.readtrail;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.InsetDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.widget.Button;
import android.widget.TextView;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

// The web app's colors (style.css :root) and square controls: the project draws no rounded corners.
final class Ui {
    static final ExecutorService WORK = Executors.newSingleThreadExecutor();
    // Network timeouts must not queue ahead of local opens, PDF rendering or progress saves.
    static final ExecutorService READER_SYNC = Executors.newSingleThreadExecutor();
    static final Handler MAIN = new Handler(Looper.getMainLooper());

    final Activity activity;
    final boolean dark;
    final int bg, paper, surface, line, ink, ink2, accent, onAccent, note;

    Ui(Activity activity) {
        this.activity = activity;
        activity.requestWindowFeature(Window.FEATURE_NO_TITLE);
        dark = (activity.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        bg = dark ? 0xff1b1a17 : 0xfff3f0e8;
        paper = dark ? 0xff22211d : 0xfffcfaf5;
        surface = dark ? 0xff2a2925 : 0xfffffefb;
        line = dark ? 0xff3a3832 : 0xffe4dfd3;
        ink = dark ? 0xffe4e0d6 : 0xff26251f;
        ink2 = dark ? 0xffaaa596 : 0xff6f6a5e;
        accent = dark ? 0xff8db596 : 0xff35573f;
        onAccent = dark ? 0xff16201a : 0xffffffff;
        note = dark ? 0xff3b3524 : 0xfffdf4cf;
    }

    // The 外观 setting: "light", "dark", or "" to follow the system.
    static boolean wantsDark(Context context) {
        String theme = context.getSharedPreferences("readtrail", Context.MODE_PRIVATE).getString("theme", "");
        if (!theme.isEmpty()) return theme.equals("dark");
        return (android.content.res.Resources.getSystem().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
    }

    // For Activity.attachBaseContext, so the colors here and the system dialogs both follow 外观.
    static Context themed(Context base) {
        // Only uiMode is set, so the rest (rotation, screen size) still follows the device.
        Configuration config = new Configuration();
        config.fontScale = 0;
        config.uiMode = base.getResources().getConfiguration().uiMode & ~Configuration.UI_MODE_NIGHT_MASK
            | (wantsDark(base) ? Configuration.UI_MODE_NIGHT_YES : Configuration.UI_MODE_NIGHT_NO);
        return base.createConfigurationContext(config);
    }

    void frame(View root, int color) {
        Window window = activity.getWindow();
        window.setStatusBarColor(color);
        window.setNavigationBarColor(color);
        if (!dark) root.setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        root.setBackgroundColor(color);
        // Android 15 draws apps under the system bars; keep the content clear of them and the keyboard.
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets;
        });
        activity.setContentView(root);
    }

    int dp(float value) {
        return Math.round(value * activity.getResources().getDisplayMetrics().density);
    }

    Button button(String text, boolean primary) {
        Button button = new Button(activity);
        button.setText(text);
        button.setAllCaps(false);
        button.setTextSize(15);
        button.setTextColor(primary ? onAccent : ink);
        button.setStateListAnimator(null);
        button.setMinHeight(dp(40));
        button.setMinimumHeight(dp(40));
        button.setPadding(dp(14), 0, dp(14), 0);
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(line),
            new ColorDrawable(primary ? accent : surface), new ColorDrawable(0xff000000)));
        return button;
    }

    TextView text(String value, float size, int color) {
        TextView view = new TextView(activity);
        view.setText(value);
        view.setTextSize(size);
        view.setTextColor(color);
        view.setGravity(Gravity.CENTER_VERTICAL);
        return view;
    }

    AlertDialog.Builder dialog() {
        return new AlertDialog.Builder(activity);
    }

    AlertDialog show(AlertDialog.Builder builder) {
        AlertDialog dialog = builder.show();
        dialog.getWindow().setBackgroundDrawable(new InsetDrawable(new ColorDrawable(surface), dp(16)));
        return dialog;
    }

    void toast(String message) {
        android.widget.Toast.makeText(activity, message, android.widget.Toast.LENGTH_LONG).show();
    }
}
