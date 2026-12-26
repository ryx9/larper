const fs = require("fs");
const path = require("path");
const {
  withAndroidManifest,
  withAppBuildGradle,
  withDangerousMod,
  withMainApplication,
} = require("@expo/config-plugins");

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function writeFile(filePath, content) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, content, "utf8");
}

function addPermissionIfMissing(manifest, name) {
  if (!Array.isArray(manifest["uses-permission"])) {
    manifest["uses-permission"] = [];
  }
  const exists = manifest["uses-permission"].some(
    (entry) => entry.$ && entry.$["android:name"] === name
  );
  if (!exists) {
    manifest["uses-permission"].push({
      $: { "android:name": name },
    });
  }
}

function upsertReceiver(application, entry) {
  if (!Array.isArray(application.receiver)) {
    application.receiver = [];
  }
  const name = entry.$["android:name"];
  const existing = application.receiver.find(
    (r) => r.$ && r.$["android:name"] === name
  );
  if (existing) {
    existing.$ = entry.$;
    if (entry["intent-filter"]) {
      existing["intent-filter"] = entry["intent-filter"];
    } else {
      delete existing["intent-filter"];
    }
    return;
  }
  application.receiver.push(entry);
}

const NOTIF_ICON_XML = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#FFFFFF"
        android:pathData="M19,3H5C3.9,3 3,3.9 3,5v14c0,1.1 0.9,2 2,2h14c1.1,0 2,-0.9 2,-2V5C21,3.9 20.1,3 19,3zM10,17l-4,-4l1.41,-1.41L10,14.17l6.59,-6.59L18,9L10,17z" />
</vector>
`;

function larperNotificationSchedulerKt(packageName) {
  return `package ${packageName}.notifications

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.PowerManager
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.Data
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import expo.modules.backgroundtask.BackgroundTaskWork
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs

object LarperNotificationScheduler {
    private const val PREFS_NAME = "larper_notifications_prefs"
    private const val KEY_PAYLOAD = "schedule_payload_json"
    private const val KEY_SCHEDULED_CODES = "scheduled_request_codes_json"
    private const val KEY_FIRED_KEYS = "fired_keys_json"

    const val CHANNEL_DUE_ID = "larper_tasks_due"
    const val CHANNEL_OVERDUE_ID = "larper_tasks_overdue"
    const val OVERDUE_NOTIFICATION_ID = 900001
    const val TEST_NOTIFICATION_ID = 900002

    const val ACTION_NOTIFY_TASK = "${packageName}.ACTION_NOTIFY_TASK"
    const val ACTION_NOTIFY_OVERDUE = "${packageName}.ACTION_NOTIFY_OVERDUE"
    const val ACTION_MARK_DONE = "${packageName}.ACTION_NOTIF_MARK_DONE"
    const val ACTION_SNOOZE_1H = "${packageName}.ACTION_NOTIF_SNOOZE_1H"
    const val ACTION_SNOOZE_TOMORROW = "${packageName}.ACTION_NOTIF_SNOOZE_TOMORROW"

    const val EXTRA_LOCAL_ID = "local_id"
    const val EXTRA_TITLE = "title"
    const val EXTRA_SUBTITLE = "subtitle"
    const val EXTRA_DUE_KEY = "due_key"
    const val EXTRA_KIND = "kind"
    const val EXTRA_PRIORITY = "priority"
    const val EXTRA_NOTIF_ID = "notif_id"
    const val EXTRA_OVERDUE_COUNT = "overdue_count"
    const val EXTRA_OVERDUE_TITLES = "overdue_titles"

    fun ensureChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val mgr = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return

        val dueChannel = NotificationChannel(
            CHANNEL_DUE_ID,
            "Due Tasks",
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "Reminders when LARPer tasks are due"
            enableVibration(true)
        }

        val overdueChannel = NotificationChannel(
            CHANNEL_OVERDUE_ID,
            "Overdue Reminders",
            NotificationManager.IMPORTANCE_DEFAULT
        ).apply {
            description = "Daily summary of overdue tasks"
        }

        mgr.createNotificationChannel(dueChannel)
        mgr.createNotificationChannel(overdueChannel)
    }

    fun taskNotificationId(localId: String, kind: String): Int {
        val raw = abs((localId + "|" + kind).hashCode())
        return 10000 + (raw % 800000)
    }

    fun alarmRequestCode(localId: String, dueKey: String, kind: String): Int {
        val raw = abs((localId + "|" + dueKey + "|" + kind).hashCode())
        return 20000 + (raw % 800000)
    }

    fun areNotificationsGranted(context: Context): Boolean {
        val enabled = NotificationManagerCompat.from(context).areNotificationsEnabled()
        if (!enabled) return false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return ContextCompat.checkSelfPermission(
                context,
                android.Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
        }
        return true
    }

    fun canScheduleExactAlarms(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true
        val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return false
        return am.canScheduleExactAlarms()
    }

    fun isIgnoringBatteryOptimizations(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true
        val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return false
        return pm.isIgnoringBatteryOptimizations(context.packageName)
    }

    private fun getFiredMap(context: Context): JSONObject {
        val raw = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getString(KEY_FIRED_KEYS, "{}") ?: "{}"
        return try {
            JSONObject(raw)
        } catch (_: Exception) {
            JSONObject()
        }
    }

    fun wasFired(context: Context, localId: String, dueKey: String, kind: String): Boolean {
        val key = "$localId|$dueKey|$kind"
        return getFiredMap(context).has(key)
    }

    fun markFired(context: Context, localId: String, dueKey: String, kind: String) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val map = getFiredMap(context)
        val now = System.currentTimeMillis()
        map.put("$localId|$dueKey|$kind", now)

        // Prune entries older than 30 days
        val cutoff = now - 30L * 24L * 60L * 60L * 1000L
        val keysToRemove = mutableListOf<String>()
        val iter = map.keys()
        while (iter.hasNext()) {
            val k = iter.next()
            if (map.optLong(k, now) < cutoff) {
                keysToRemove.add(k)
            }
        }
        for (k in keysToRemove) {
            map.remove(k)
        }
        prefs.edit().putString(KEY_FIRED_KEYS, map.toString()).apply()
    }

    private fun setAlarm(
        context: Context,
        alarmManager: AlarmManager,
        triggerAtMs: Long,
        pendingIntent: PendingIntent
    ) {
        try {
            if (canScheduleExactAlarms(context)) {
                alarmManager.setExactAndAllowWhileIdle(
                    AlarmManager.RTC_WAKEUP,
                    triggerAtMs,
                    pendingIntent
                )
            } else {
                alarmManager.setAndAllowWhileIdle(
                    AlarmManager.RTC_WAKEUP,
                    triggerAtMs,
                    pendingIntent
                )
            }
        } catch (_: SecurityException) {
            alarmManager.setAndAllowWhileIdle(
                AlarmManager.RTC_WAKEUP,
                triggerAtMs,
                pendingIntent
            )
        } catch (_: Exception) {
            // Ignore unexpected platform alarm errors
        }
    }

    fun cancelAllScheduled(context: Context) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
        val raw = prefs.getString(KEY_SCHEDULED_CODES, "[]") ?: "[]"
        val arr = try {
            JSONArray(raw)
        } catch (_: Exception) {
            JSONArray()
        }
        for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            val code = obj.optInt("code", -1)
            val action = obj.optString("action", ACTION_NOTIFY_TASK)
            if (code < 0) continue
            val intent = Intent(context, LarperNotificationReceiver::class.java).apply {
                this.action = action
            }
            val pi = PendingIntent.getBroadcast(
                context,
                code,
                intent,
                PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
            )
            if (pi != null) {
                alarmManager.cancel(pi)
                pi.cancel()
            }
        }
        prefs.edit().putString(KEY_SCHEDULED_CODES, "[]").apply()
    }

    fun syncSchedule(context: Context, payloadJson: String): Int {
        ensureChannels(context)
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit().putString(KEY_PAYLOAD, payloadJson).apply()
        return rescheduleFromPrefs(context)
    }

    fun rescheduleFromPrefs(context: Context): Int {
        ensureChannels(context)
        cancelAllScheduled(context)

        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val raw = prefs.getString(KEY_PAYLOAD, null) ?: return 0
        val payload = try {
            JSONObject(raw)
        } catch (_: Exception) {
            return 0
        }

        val settings = payload.optJSONObject("settings")
        if (settings != null && !settings.optBoolean("enabled", true)) {
            return 0
        }

        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return 0
        val recordedCodes = JSONArray()
        val nowMs = System.currentTimeMillis()
        var count = 0

        val tasks = payload.optJSONArray("tasks")
        if (tasks != null) {
            for (i in 0 until tasks.length()) {
                val t = tasks.optJSONObject(i) ?: continue
                val localId = t.optString("local_id", "")
                val title = t.optString("title", "Task due")
                val dueKey = t.optString("due_key", "")
                val kind = t.optString("kind", "due")
                val subtitle = t.optString("subtitle", "Due today")
                val priority = t.optString("priority", "")
                val triggerAtMs = t.optLong("triggerAtMs", 0L)

                if (localId.isBlank() || dueKey.isBlank() || triggerAtMs <= 0L) continue
                if (wasFired(context, localId, dueKey, kind)) continue

                val fireAt = if (triggerAtMs < nowMs + 1_000L) nowMs + 1_500L else triggerAtMs
                val reqCode = alarmRequestCode(localId, dueKey, kind)
                val intent = Intent(context, LarperNotificationReceiver::class.java).apply {
                    action = ACTION_NOTIFY_TASK
                    putExtra(EXTRA_LOCAL_ID, localId)
                    putExtra(EXTRA_TITLE, title)
                    putExtra(EXTRA_SUBTITLE, subtitle)
                    putExtra(EXTRA_DUE_KEY, dueKey)
                    putExtra(EXTRA_KIND, kind)
                    putExtra(EXTRA_PRIORITY, priority)
                }
                val pi = PendingIntent.getBroadcast(
                    context,
                    reqCode,
                    intent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
                setAlarm(context, alarmManager, fireAt, pi)
                recordedCodes.put(JSONObject().apply {
                    put("code", reqCode)
                    put("action", ACTION_NOTIFY_TASK)
                })
                count++
            }
        }

        val overdue = payload.optJSONObject("overdueDigest")
        if (overdue != null) {
            val ovCount = overdue.optInt("count", 0)
            val ovKey = overdue.optString("dueKey", "")
            val ovTrigger = overdue.optLong("triggerAtMs", 0L)
            val titlesArr = overdue.optJSONArray("titles") ?: JSONArray()
            if (ovCount > 0 && ovKey.isNotBlank() && ovTrigger > 0L && !wasFired(context, "__overdue__", ovKey, "overdue")) {
                val fireAt = if (ovTrigger < nowMs + 1_000L) nowMs + 2_500L else ovTrigger
                val reqCode = alarmRequestCode("__overdue__", ovKey, "overdue")
                val intent = Intent(context, LarperNotificationReceiver::class.java).apply {
                    action = ACTION_NOTIFY_OVERDUE
                    putExtra(EXTRA_DUE_KEY, ovKey)
                    putExtra(EXTRA_OVERDUE_COUNT, ovCount)
                    putExtra(EXTRA_OVERDUE_TITLES, titlesArr.toString())
                }
                val pi = PendingIntent.getBroadcast(
                    context,
                    reqCode,
                    intent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
                setAlarm(context, alarmManager, fireAt, pi)
                recordedCodes.put(JSONObject().apply {
                    put("code", reqCode)
                    put("action", ACTION_NOTIFY_OVERDUE)
                })
                count++
            }
        }

        prefs.edit().putString(KEY_SCHEDULED_CODES, recordedCodes.toString()).apply()
        return count
    }

    fun scheduleSnooze1h(
        context: Context,
        localId: String,
        title: String,
        priority: String
    ) {
        ensureChannels(context)
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
        val fireAt = System.currentTimeMillis() + 60L * 60L * 1000L
        val dueKey = "snooze_$fireAt"
        val reqCode = alarmRequestCode(localId, dueKey, "due")
        val intent = Intent(context, LarperNotificationReceiver::class.java).apply {
            action = ACTION_NOTIFY_TASK
            putExtra(EXTRA_LOCAL_ID, localId)
            putExtra(EXTRA_TITLE, title)
            putExtra(EXTRA_SUBTITLE, "Snoozed reminder")
            putExtra(EXTRA_DUE_KEY, dueKey)
            putExtra(EXTRA_KIND, "due")
            putExtra(EXTRA_PRIORITY, priority)
        }
        val pi = PendingIntent.getBroadcast(
            context,
            reqCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        setAlarm(context, alarmManager, fireAt, pi)
    }

    fun enqueueImmediateBackgroundSync(context: Context): Boolean {
        return try {
            val data = Data.Builder()
                .putString("appScopeKey", context.packageName)
                .build()
            val constraints = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build()
            val req = OneTimeWorkRequestBuilder<BackgroundTaskWork>()
                .setInputData(data)
                .setConstraints(constraints)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(
                "LARPER_IMMEDIATE_BG_SYNC",
                ExistingWorkPolicy.APPEND_OR_REPLACE,
                req
            )
            true
        } catch (_: Throwable) {
            false
        }
    }
}
`;
}

function larperNotificationReceiverKt(packageName) {
  return `package ${packageName}.notifications

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import ${packageName}.R
import ${packageName}.widgets.LarperWidgetPrefs
import org.json.JSONArray
import kotlin.math.abs

class LarperNotificationReceiver : BroadcastReceiver() {

    private fun openDeepLink(context: Context, uriStr: String, reqCode: Int): PendingIntent {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(uriStr)).apply {
            setPackage(context.packageName)
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        return PendingIntent.getActivity(
            context,
            reqCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    private fun actionPendingIntent(
        context: Context,
        action: String,
        localId: String,
        title: String,
        priority: String,
        notifId: Int,
        reqCode: Int
    ): PendingIntent {
        val intent = Intent(context, LarperNotificationReceiver::class.java).apply {
            this.action = action
            putExtra(LarperNotificationScheduler.EXTRA_LOCAL_ID, localId)
            putExtra(LarperNotificationScheduler.EXTRA_TITLE, title)
            putExtra(LarperNotificationScheduler.EXTRA_PRIORITY, priority)
            putExtra(LarperNotificationScheduler.EXTRA_NOTIF_ID, notifId)
        }
        return PendingIntent.getBroadcast(
            context,
            reqCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    override fun onReceive(context: Context, intent: Intent) {
        LarperNotificationScheduler.ensureChannels(context)
        val mgr = NotificationManagerCompat.from(context)

        when (intent.action) {
            LarperNotificationScheduler.ACTION_NOTIFY_TASK -> {
                if (!LarperNotificationScheduler.areNotificationsGranted(context)) return
                val localId = intent.getStringExtra(LarperNotificationScheduler.EXTRA_LOCAL_ID) ?: return
                val title = intent.getStringExtra(LarperNotificationScheduler.EXTRA_TITLE) ?: "Task due"
                val subtitle = intent.getStringExtra(LarperNotificationScheduler.EXTRA_SUBTITLE) ?: "Due today"
                val dueKey = intent.getStringExtra(LarperNotificationScheduler.EXTRA_DUE_KEY) ?: return
                val kind = intent.getStringExtra(LarperNotificationScheduler.EXTRA_KIND) ?: "due"
                val priority = intent.getStringExtra(LarperNotificationScheduler.EXTRA_PRIORITY) ?: ""

                if (LarperNotificationScheduler.wasFired(context, localId, dueKey, kind)) return
                LarperNotificationScheduler.markFired(context, localId, dueKey, kind)

                val notifId = LarperNotificationScheduler.taskNotificationId(localId, kind)
                val reqBase = 100000 + (abs(localId.hashCode()) % 500000) * 10
                val isHigh = priority.equals("high", ignoreCase = true)

                val builder = NotificationCompat.Builder(context, LarperNotificationScheduler.CHANNEL_DUE_ID)
                    .setSmallIcon(R.drawable.larper_ic_notif)
                    .setContentTitle(title)
                    .setContentText(subtitle)
                    .setAutoCancel(true)
                    .setCategory(NotificationCompat.CATEGORY_REMINDER)
                    .setPriority(
                        if (isHigh) NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_DEFAULT
                    )
                    .setContentIntent(
                        openDeepLink(context, "larper://task/\${Uri.encode(localId)}", reqBase + 1)
                    )
                    .addAction(
                        0,
                        "Done",
                        actionPendingIntent(
                            context,
                            LarperNotificationScheduler.ACTION_MARK_DONE,
                            localId,
                            title,
                            priority,
                            notifId,
                            reqBase + 2
                        )
                    )
                    .addAction(
                        0,
                        "+1h",
                        actionPendingIntent(
                            context,
                            LarperNotificationScheduler.ACTION_SNOOZE_1H,
                            localId,
                            title,
                            priority,
                            notifId,
                            reqBase + 3
                        )
                    )
                    .addAction(
                        0,
                        "Tomorrow",
                        actionPendingIntent(
                            context,
                            LarperNotificationScheduler.ACTION_SNOOZE_TOMORROW,
                            localId,
                            title,
                            priority,
                            notifId,
                            reqBase + 4
                        )
                    )

                try {
                    mgr.notify(notifId, builder.build())
                } catch (_: SecurityException) {
                    // Permission revoked after scheduling
                }
            }

            LarperNotificationScheduler.ACTION_NOTIFY_OVERDUE -> {
                if (!LarperNotificationScheduler.areNotificationsGranted(context)) return
                val dueKey = intent.getStringExtra(LarperNotificationScheduler.EXTRA_DUE_KEY) ?: return
                val count = intent.getIntExtra(LarperNotificationScheduler.EXTRA_OVERDUE_COUNT, 0)
                if (count <= 0) return
                if (LarperNotificationScheduler.wasFired(context, "__overdue__", dueKey, "overdue")) return
                LarperNotificationScheduler.markFired(context, "__overdue__", dueKey, "overdue")

                val titlesJson = intent.getStringExtra(LarperNotificationScheduler.EXTRA_OVERDUE_TITLES) ?: "[]"
                val titles = try {
                    JSONArray(titlesJson)
                } catch (_: Exception) {
                    JSONArray()
                }
                val inbox = NotificationCompat.InboxStyle()
                val firstLine = if (titles.length() > 0) titles.optString(0) else "Review overdue tasks"
                for (i in 0 until titles.length().coerceAtMost(4)) {
                    inbox.addLine(titles.optString(i))
                }
                if (count > 4) {
                    inbox.setSummaryText("+\${count - 4} more")
                }

                val heading = if (count == 1) "1 overdue task" else "\$count overdue tasks"
                val builder = NotificationCompat.Builder(context, LarperNotificationScheduler.CHANNEL_OVERDUE_ID)
                    .setSmallIcon(R.drawable.larper_ic_notif)
                    .setContentTitle(heading)
                    .setContentText(firstLine)
                    .setStyle(inbox)
                    .setAutoCancel(true)
                    .setCategory(NotificationCompat.CATEGORY_REMINDER)
                    .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                    .setContentIntent(
                        openDeepLink(context, "larper://tasks", LarperNotificationScheduler.OVERDUE_NOTIFICATION_ID)
                    )

                try {
                    mgr.notify(LarperNotificationScheduler.OVERDUE_NOTIFICATION_ID, builder.build())
                } catch (_: SecurityException) {
                    // Permission revoked after scheduling
                }
            }

            LarperNotificationScheduler.ACTION_MARK_DONE -> {
                val localId = intent.getStringExtra(LarperNotificationScheduler.EXTRA_LOCAL_ID) ?: return
                val notifId = intent.getIntExtra(LarperNotificationScheduler.EXTRA_NOTIF_ID, -1)
                if (notifId >= 0) mgr.cancel(notifId)
                LarperWidgetPrefs.recordPendingToggle(context, localId, explicitDone = true)
                LarperWidgetPrefs.updateAllWidgets(context)
                LarperNotificationScheduler.enqueueImmediateBackgroundSync(context)
            }

            LarperNotificationScheduler.ACTION_SNOOZE_1H -> {
                val localId = intent.getStringExtra(LarperNotificationScheduler.EXTRA_LOCAL_ID) ?: return
                val title = intent.getStringExtra(LarperNotificationScheduler.EXTRA_TITLE) ?: "Task due"
                val priority = intent.getStringExtra(LarperNotificationScheduler.EXTRA_PRIORITY) ?: ""
                val notifId = intent.getIntExtra(LarperNotificationScheduler.EXTRA_NOTIF_ID, -1)
                if (notifId >= 0) mgr.cancel(notifId)
                LarperNotificationScheduler.scheduleSnooze1h(context, localId, title, priority)
            }

            LarperNotificationScheduler.ACTION_SNOOZE_TOMORROW -> {
                val localId = intent.getStringExtra(LarperNotificationScheduler.EXTRA_LOCAL_ID) ?: return
                val notifId = intent.getIntExtra(LarperNotificationScheduler.EXTRA_NOTIF_ID, -1)
                if (notifId >= 0) mgr.cancel(notifId)
                LarperWidgetPrefs.recordPendingSnoozeTomorrow(context, localId)
                LarperWidgetPrefs.updateAllWidgets(context)
                LarperNotificationScheduler.enqueueImmediateBackgroundSync(context)
            }
        }
    }
}
`;
}

function larperNotificationBootReceiverKt(packageName) {
  return `package ${packageName}.notifications

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class LarperNotificationBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_MY_PACKAGE_REPLACED,
            Intent.ACTION_TIME_CHANGED,
            Intent.ACTION_TIMEZONE_CHANGED -> {
                LarperNotificationScheduler.rescheduleFromPrefs(context)
            }
        }
    }
}
`;
}

function larperNotificationModuleKt(packageName) {
  return `package ${packageName}.notifications

import android.app.PendingIntent
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import ${packageName}.R

class LarperNotificationModule(private val ctx: ReactApplicationContext) :
    ReactContextBaseJavaModule(ctx) {

    override fun getName(): String = "LarperNotificationModule"

    @ReactMethod
    fun syncNotificationSchedule(payloadJson: String, promise: Promise) {
        try {
            val count = LarperNotificationScheduler.syncSchedule(ctx, payloadJson)
            promise.resolve(count)
        } catch (e: Exception) {
            promise.reject("NOTIF_SCHEDULE_ERROR", e)
        }
    }

    @ReactMethod
    fun cancelAllNotifications(promise: Promise) {
        try {
            LarperNotificationScheduler.cancelAllScheduled(ctx)
            NotificationManagerCompat.from(ctx).cancelAll()
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("NOTIF_CANCEL_ERROR", e)
        }
    }

    @ReactMethod
    fun getPermissionStatus(promise: Promise) {
        try {
            val map = Arguments.createMap()
            map.putBoolean(
                "notificationsGranted",
                LarperNotificationScheduler.areNotificationsGranted(ctx)
            )
            map.putBoolean(
                "exactAlarmsAllowed",
                LarperNotificationScheduler.canScheduleExactAlarms(ctx)
            )
            map.putBoolean(
                "ignoringBatteryOptimizations",
                LarperNotificationScheduler.isIgnoringBatteryOptimizations(ctx)
            )
            promise.resolve(map)
        } catch (_: Exception) {
            promise.resolve(Arguments.createMap().apply {
                putBoolean("notificationsGranted", false)
                putBoolean("exactAlarmsAllowed", false)
                putBoolean("ignoringBatteryOptimizations", false)
            })
        }
    }

    @ReactMethod
    fun openExactAlarmSettings(promise: Promise) {
        try {
            val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM).apply {
                    data = Uri.parse("package:\${ctx.packageName}")
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK
                }
            } else {
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.parse("package:\${ctx.packageName}")
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK
                }
            }
            ctx.startActivity(intent)
            promise.resolve(true)
        } catch (_: Exception) {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun openBatterySettings(promise: Promise) {
        try {
            val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).apply {
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK
                }
            } else {
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.parse("package:\${ctx.packageName}")
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK
                }
            }
            ctx.startActivity(intent)
            promise.resolve(true)
        } catch (_: Exception) {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun openNotificationSettings(promise: Promise) {
        try {
            val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                    putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName)
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK
                }
            } else {
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.parse("package:\${ctx.packageName}")
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK
                }
            }
            ctx.startActivity(intent)
            promise.resolve(true)
        } catch (_: Exception) {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun sendTestNotification(promise: Promise) {
        try {
            LarperNotificationScheduler.ensureChannels(ctx)
            if (!LarperNotificationScheduler.areNotificationsGranted(ctx)) {
                promise.resolve(false)
                return
            }
            val openIntent = Intent(Intent.ACTION_VIEW, Uri.parse("larper://tasks")).apply {
                setPackage(ctx.packageName)
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val pi = PendingIntent.getActivity(
                ctx,
                LarperNotificationScheduler.TEST_NOTIFICATION_ID,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val notif = NotificationCompat.Builder(ctx, LarperNotificationScheduler.CHANNEL_DUE_ID)
                .setSmallIcon(R.drawable.larper_ic_notif)
                .setContentTitle("LARPer reminder test")
                .setContentText("Due-task notifications are working.")
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setContentIntent(pi)
                .build()
            NotificationManagerCompat.from(ctx).notify(
                LarperNotificationScheduler.TEST_NOTIFICATION_ID,
                notif
            )
            promise.resolve(true)
        } catch (_: SecurityException) {
            promise.resolve(false)
        } catch (e: Exception) {
            promise.reject("NOTIF_TEST_ERROR", e)
        }
    }

    @ReactMethod
    fun triggerBackgroundSyncNow(promise: Promise) {
        try {
            val ok = LarperNotificationScheduler.enqueueImmediateBackgroundSync(ctx)
            promise.resolve(ok)
        } catch (_: Exception) {
            promise.resolve(false)
        }
    }
}
`;
}

function larperNotificationPackageKt(packageName) {
  return `package ${packageName}.notifications

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class LarperNotificationPackage : ReactPackage {
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
        return listOf(LarperNotificationModule(reactContext))
    }

    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> {
        return emptyList()
    }
}
`;
}

const withLarperNotifications = (config) => {
  config = withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest;
    addPermissionIfMissing(manifest, "android.permission.POST_NOTIFICATIONS");
    addPermissionIfMissing(manifest, "android.permission.RECEIVE_BOOT_COMPLETED");
    addPermissionIfMissing(manifest, "android.permission.SCHEDULE_EXACT_ALARM");
    addPermissionIfMissing(manifest, "android.permission.WAKE_LOCK");

    const application = manifest.application?.[0];
    if (application) {
      upsertReceiver(application, {
        $: {
          "android:name": ".notifications.LarperNotificationReceiver",
          "android:exported": "false",
        },
      });
      upsertReceiver(application, {
        $: {
          "android:name": ".notifications.LarperNotificationBootReceiver",
          "android:exported": "true",
        },
        "intent-filter": [
          {
            action: [
              { $: { "android:name": "android.intent.action.BOOT_COMPLETED" } },
              { $: { "android:name": "android.intent.action.MY_PACKAGE_REPLACED" } },
              { $: { "android:name": "android.intent.action.TIME_SET" } },
              { $: { "android:name": "android.intent.action.TIMEZONE_CHANGED" } },
            ],
          },
        ],
      });
    }
    return cfg;
  });

  config = withAppBuildGradle(config, (cfg) => {
    const contents = cfg.modResults.contents;
    if (!contents.includes("androidx.work:work-runtime-ktx")) {
      const dep =
        cfg.modResults.language === "kts"
          ? 'implementation("androidx.work:work-runtime-ktx:2.10.5")'
          : 'implementation "androidx.work:work-runtime-ktx:2.10.5"';
      cfg.modResults.contents = contents.replace(
        /^dependencies\s*\{/m,
        (match) => `${match}\n    ${dep}`
      );
    }
    return cfg;
  });

  config = withMainApplication(config, (cfg) => {
    const pkg = cfg.android?.package || "com.larper.mobile";
    let contents = cfg.modResults.contents;
    if (cfg.modResults.language === "kt") {
      const importLine = `import ${pkg}.notifications.LarperNotificationPackage`;
      if (!contents.includes(importLine)) {
        contents = contents.replace(
          /package [^\n]+\n/,
          (match) => `${match}\n${importLine}\n`
        );
      }
      if (!contents.includes("LarperNotificationPackage()")) {
        contents = contents.replace(
          /PackageList\(this\)\.packages\.apply\s*\{/,
          (match) => `${match}\n              add(LarperNotificationPackage())`
        );
      }
    }
    cfg.modResults.contents = contents;
    return cfg;
  });

  config = withDangerousMod(config, [
    "android",
    async (cfg) => {
      const pkg = cfg.android?.package || "com.larper.mobile";
      const pkgPath = pkg.replace(/\./g, "/");
      const androidRoot = cfg.modRequest.platformProjectRoot;

      const javaDir = path.join(androidRoot, "app/src/main/java", pkgPath, "notifications");
      writeFile(
        path.join(javaDir, "LarperNotificationScheduler.kt"),
        larperNotificationSchedulerKt(pkg)
      );
      writeFile(
        path.join(javaDir, "LarperNotificationReceiver.kt"),
        larperNotificationReceiverKt(pkg)
      );
      writeFile(
        path.join(javaDir, "LarperNotificationBootReceiver.kt"),
        larperNotificationBootReceiverKt(pkg)
      );
      writeFile(
        path.join(javaDir, "LarperNotificationModule.kt"),
        larperNotificationModuleKt(pkg)
      );
      writeFile(
        path.join(javaDir, "LarperNotificationPackage.kt"),
        larperNotificationPackageKt(pkg)
      );

      const resDir = path.join(androidRoot, "app/src/main/res");
      writeFile(path.join(resDir, "drawable/larper_ic_notif.xml"), NOTIF_ICON_XML);

      return cfg;
    },
  ]);

  return config;
};

module.exports = withLarperNotifications;
