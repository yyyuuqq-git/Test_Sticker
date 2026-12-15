package com.praisesticker.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.os.Build;
import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    public static final String FCM_CHANNEL_ID = "praise_sticker_push";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        preventDuplicateWebViewImeShrink();
        ensureFcmNotificationChannel();
    }

    /**
     * Capacitor 9's built-in `SystemBars` plugin already resizes `DecorView` via bottom padding
     * equal to `imeInsets.bottom` when the soft keyboard opens. Stripping `Type.ime()` right on
     * the `WebView` prevents Chromium WebView 139+ from shrinking its internal visual viewport
     * a second time on top of the already-resized `DecorView`.
     */
    private void preventDuplicateWebViewImeShrink() {
        if (getBridge() == null || getBridge().getWebView() == null) {
            return;
        }
        final WebView webView = getBridge().getWebView();
        ViewCompat.setOnApplyWindowInsetsListener(webView, (view, windowInsets) -> {
            WindowInsetsCompat cleaned = new WindowInsetsCompat.Builder(windowInsets)
                .setInsets(WindowInsetsCompat.Type.ime(), Insets.NONE)
                .setVisible(WindowInsetsCompat.Type.ime(), false)
                .build();
            return ViewCompat.onApplyWindowInsets(view, cleaned);
        });
    }

    private void ensureFcmNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager == null) {
                return;
            }
            NotificationChannel channel = new NotificationChannel(
                FCM_CHANNEL_ID,
                "칭찬 스티커판 실시간 알림",
                NotificationManager.IMPORTANCE_HIGH
            );
            channel.setDescription("새로운 칭찬 스티커가 부착되면 앱이 꺼져 있어도 상단 알림을 표시합니다.");
            channel.enableVibration(true);
            channel.setVibrationPattern(new long[] { 0, 200, 100, 200, 100, 200 });
            channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            manager.createNotificationChannel(channel);
        }
    }
}
