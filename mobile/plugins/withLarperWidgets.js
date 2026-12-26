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

function addReceiverIfMissing(application, name, label, xmlResource, extraActions = []) {
  if (!Array.isArray(application.receiver)) {
    application.receiver = [];
  }
  const existing = application.receiver.find(
    (r) => r.$ && r.$["android:name"] === name
  );

  const actions = [
    { $: { "android:name": "android.appwidget.action.APPWIDGET_UPDATE" } },
    ...extraActions.map((act) => ({ $: { "android:name": act } })),
  ];

  const receiverEntry = {
    $: {
      "android:name": name,
      "android:exported": "true",
      "android:label": label,
    },
    "intent-filter": [{ action: actions }],
    "meta-data": [
      {
        $: {
          "android:name": "android.appwidget.provider",
          "android:resource": xmlResource,
        },
      },
    ],
  };

  if (existing) {
    existing.$ = receiverEntry.$;
    existing["intent-filter"] = receiverEntry["intent-filter"];
    existing["meta-data"] = receiverEntry["meta-data"];
    return;
  }
  application.receiver.push(receiverEntry);
}

function larperWidgetPrefsKt(packageName) {
  return `package ${packageName}.widgets

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Shader
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

data class ResolvedWidgetColors(
    val isDark: Boolean,
    val surface: Int,
    val surfaceAlt: Int,
    val card: Int,
    val accent: Int,
    val accentSoft: Int,
    val onAccent: Int,
    val ink: Int,
    val secondary: Int,
    val border: Int,
    val danger: Int,
    val dangerSoft: Int,
    val amber: Int
)

data class WidgetBoundsDp(
    val widthDp: Int,
    val heightDp: Int
)

object LarperWidgetPrefs {
    private const val PREFS_NAME = "larper_widgets_prefs"
    private const val KEY_SNAPSHOT = "snapshot_json"
    private const val KEY_PENDING_TOGGLES = "pending_toggles_json"
    private const val KEY_PENDING_ACTIONS = "pending_actions_json"
    private const val KEY_FILTER_PREFIX = "tasks_filter_"
    private const val KEY_NOTE_INDEX_PREFIX = "note_index_"

    fun saveSnapshot(context: Context, json: String) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_SNAPSHOT, json)
            .apply()
    }

    fun getSnapshot(context: Context): JSONObject? {
        val raw = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getString(KEY_SNAPSHOT, null) ?: return null
        return try {
            JSONObject(raw)
        } catch (_: Exception) {
            null
        }
    }

    fun getWidgetFilterOverride(context: Context, appWidgetId: Int, defaultFilter: String): String {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        return prefs.getString("\${KEY_FILTER_PREFIX}\$appWidgetId", null) ?: defaultFilter
    }

    fun cycleWidgetFilter(context: Context, appWidgetId: Int, defaultFilter: String): String {
        val order = listOf("today_overdue", "overdue", "high", "active")
        val current = getWidgetFilterOverride(context, appWidgetId, defaultFilter)
        val idx = order.indexOf(current)
        val next = order[(if (idx >= 0) idx + 1 else 0) % order.size]
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString("\${KEY_FILTER_PREFIX}\$appWidgetId", next)
            .apply()
        return next
    }

    fun getNoteIndex(context: Context, appWidgetId: Int): Int {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        return prefs.getInt("\${KEY_NOTE_INDEX_PREFIX}\$appWidgetId", 0).coerceAtLeast(0)
    }

    fun shiftNoteIndex(context: Context, appWidgetId: Int, delta: Int, count: Int): Int {
        if (count <= 0) return 0
        val current = getNoteIndex(context, appWidgetId) % count
        val next = ((current + delta) % count + count) % count
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putInt("\${KEY_NOTE_INDEX_PREFIX}\$appWidgetId", next)
            .apply()
        return next
    }

    fun clearWidgetInstancePrefs(context: Context, appWidgetIds: IntArray) {
        val editor = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit()
        for (id in appWidgetIds) {
            editor.remove("\${KEY_FILTER_PREFIX}\$id")
            editor.remove("\${KEY_NOTE_INDEX_PREFIX}\$id")
        }
        editor.apply()
    }

    private fun appendPendingAction(context: Context, actionObj: JSONObject) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val raw = prefs.getString(KEY_PENDING_ACTIONS, "[]") ?: "[]"
        val arr = try {
            JSONArray(raw)
        } catch (_: Exception) {
            JSONArray()
        }
        arr.put(actionObj)
        prefs.edit().putString(KEY_PENDING_ACTIONS, arr.toString()).commit()
    }

    fun recordPendingToggle(context: Context, localId: String, explicitDone: Boolean? = null) {
        // Optimistically flip/set matching task across both tasks and allTasks arrays
        var targetDone: Boolean? = explicitDone
        val snap = getSnapshot(context)
        if (snap != null) {
            val resTasks = flipTaskInArray(snap.optJSONArray("tasks"), localId, explicitDone)
            val resAll = flipTaskInArray(snap.optJSONArray("allTasks"), localId, explicitDone)
            val chosen = if (resAll.first != 0) resAll else resTasks
            if (targetDone == null) {
                targetDone = chosen.second
            }
            val delta = chosen.first
            if (delta != 0) {
                val stats = snap.optJSONObject("stats")
                if (stats != null) {
                    val active = (stats.optInt("activeCount", 0) + delta).coerceAtLeast(0)
                    val completed = (stats.optInt("completedCount", 0) - delta).coerceAtLeast(0)
                    stats.put("activeCount", active)
                    stats.put("completedCount", completed)
                    stats.put("pendingSyncCount", stats.optInt("pendingSyncCount", 0) + 1)
                }
            }
            saveSnapshot(context, snap.toString())
        }

        val obj = JSONObject()
        obj.put("type", "toggle")
        obj.put("localId", localId)
        if (targetDone != null) {
            obj.put("isDone", targetDone)
        }
        obj.put("ts", System.currentTimeMillis())
        appendPendingAction(context, obj)
    }

    private fun flipTaskInArray(
        arr: JSONArray?,
        localId: String,
        explicitDone: Boolean?
    ): Pair<Int, Boolean?> {
        if (arr == null) return Pair(0, explicitDone)
        for (i in 0 until arr.length()) {
            val item = arr.optJSONObject(i) ?: continue
            if (item.optString("local_id") == localId) {
                val prevDone = item.optBoolean("is_done", false)
                val nextDone = explicitDone ?: !prevDone
                item.put("is_done", nextDone)
                val delta = when {
                    prevDone == nextDone -> 0
                    nextDone -> -1
                    else -> 1
                }
                return Pair(delta, nextDone)
            }
        }
        return Pair(0, explicitDone)
    }

    fun enqueueImmediateBackgroundSync(context: Context): Boolean {
        return try {
            val data = androidx.work.Data.Builder()
                .putString("appScopeKey", context.packageName)
                .build()
            val constraints = androidx.work.Constraints.Builder()
                .setRequiredNetworkType(androidx.work.NetworkType.CONNECTED)
                .build()
            val req = androidx.work.OneTimeWorkRequestBuilder<expo.modules.backgroundtask.BackgroundTaskWork>()
                .setInputData(data)
                .setConstraints(constraints)
                .build()
            androidx.work.WorkManager.getInstance(context).enqueueUniqueWork(
                "LARPER_IMMEDIATE_BG_SYNC",
                androidx.work.ExistingWorkPolicy.APPEND_OR_REPLACE,
                req
            )
            true
        } catch (_: Throwable) {
            false
        }
    }

    fun recordPendingSnoozeToday(context: Context, localId: String) {
        val obj = JSONObject()
        obj.put("type", "snooze_today")
        obj.put("localId", localId)
        obj.put("ts", System.currentTimeMillis())
        appendPendingAction(context, obj)

        val snap = getSnapshot(context)
        if (snap != null) {
            val todayIso = snap.optString("todayIso", "")
            val changed = snoozeTaskInArray(snap.optJSONArray("tasks"), localId, todayIso) ||
                snoozeTaskInArray(snap.optJSONArray("allTasks"), localId, todayIso)
            if (changed) {
                val stats = snap.optJSONObject("stats")
                if (stats != null) {
                    stats.put("overdueCount", (stats.optInt("overdueCount", 0) - 1).coerceAtLeast(0))
                    stats.put("pendingSyncCount", stats.optInt("pendingSyncCount", 0) + 1)
                }
            }
            saveSnapshot(context, snap.toString())
        }
    }

    fun recordPendingSnoozeTomorrow(context: Context, localId: String) {
        val obj = JSONObject()
        obj.put("type", "snooze_tomorrow")
        obj.put("localId", localId)
        obj.put("ts", System.currentTimeMillis())
        appendPendingAction(context, obj)

        val snap = getSnapshot(context)
        if (snap != null) {
            val cal = java.util.Calendar.getInstance()
            cal.add(java.util.Calendar.DAY_OF_YEAR, 1)
            val tomorrowIso = String.format(
                java.util.Locale.US,
                "%04d-%02d-%02d",
                cal.get(java.util.Calendar.YEAR),
                cal.get(java.util.Calendar.MONTH) + 1,
                cal.get(java.util.Calendar.DAY_OF_MONTH)
            )
            val changed = snoozeTaskInArray(snap.optJSONArray("tasks"), localId, tomorrowIso, "Tomorrow") ||
                snoozeTaskInArray(snap.optJSONArray("allTasks"), localId, tomorrowIso, "Tomorrow")
            if (changed) {
                val stats = snap.optJSONObject("stats")
                if (stats != null) {
                    stats.put("overdueCount", (stats.optInt("overdueCount", 0) - 1).coerceAtLeast(0))
                    stats.put("pendingSyncCount", stats.optInt("pendingSyncCount", 0) + 1)
                }
            }
            saveSnapshot(context, snap.toString())
        }
    }

    private fun snoozeTaskInArray(
        arr: JSONArray?,
        localId: String,
        targetIso: String,
        label: String = "Today"
    ): Boolean {
        if (arr == null) return false
        var changed = false
        for (i in 0 until arr.length()) {
            val item = arr.optJSONObject(i) ?: continue
            if (item.optString("local_id") == localId) {
                if (item.optBoolean("is_overdue", false)) changed = true
                item.put("is_overdue", false)
                item.put("due_label", label)
                if (targetIso.isNotBlank()) {
                    val prevDue = item.optString("due_date", "")
                    val suffix = if (prevDue.length > 10) prevDue.substring(10) else ""
                    item.put("due_date", targetIso + suffix)
                }
            }
        }
        return changed
    }

    fun recordPendingSyncNow(context: Context) {
        val obj = JSONObject()
        obj.put("type", "sync_now")
        obj.put("ts", System.currentTimeMillis())
        appendPendingAction(context, obj)
    }

    fun consumePendingToggles(context: Context): String {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val raw = prefs.getString(KEY_PENDING_TOGGLES, "[]") ?: "[]"
        prefs.edit().putString(KEY_PENDING_TOGGLES, "[]").commit()
        return raw
    }

    fun consumePendingActions(context: Context): String {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val raw = prefs.getString(KEY_PENDING_ACTIONS, "[]") ?: "[]"
        prefs.edit().putString(KEY_PENDING_ACTIONS, "[]").commit()
        return raw
    }

    fun getWidgetBoundsDp(
        context: Context,
        manager: AppWidgetManager,
        appWidgetId: Int,
        fallbackWidthDp: Int,
        fallbackHeightDp: Int
    ): WidgetBoundsDp {
        return try {
            val opts = manager.getAppWidgetOptions(appWidgetId)
            val isLandscape =
                context.resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
            val w = if (isLandscape) {
                opts.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, fallbackWidthDp)
            } else {
                opts.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, fallbackWidthDp)
            }
            val h = if (isLandscape) {
                opts.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, fallbackHeightDp)
            } else {
                opts.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, fallbackHeightDp)
            }
            WidgetBoundsDp(
                widthDp = if (w > 40) w else fallbackWidthDp,
                heightDp = if (h > 40) h else fallbackHeightDp
            )
        } catch (_: Exception) {
            WidgetBoundsDp(fallbackWidthDp, fallbackHeightDp)
        }
    }

    fun isSystemDark(context: Context): Boolean {
        val uiMode = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
        return uiMode == Configuration.UI_MODE_NIGHT_YES
    }

    private fun colorFromRes(context: Context, resId: Int, fallbackHex: String): Int {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                context.resources.getColor(resId, context.theme)
            } else {
                Color.parseColor(fallbackHex)
            }
        } catch (_: Exception) {
            Color.parseColor(fallbackHex)
        }
    }

    private fun blend(c1: Int, c2: Int, ratio: Float): Int {
        val r = ratio.coerceIn(0f, 1f)
        val inv = 1f - r
        val red = (Color.red(c1) * inv + Color.red(c2) * r).roundToInt()
        val green = (Color.green(c1) * inv + Color.green(c2) * r).roundToInt()
        val blue = (Color.blue(c1) * inv + Color.blue(c2) * r).roundToInt()
        return Color.argb(255, red, green, blue)
    }

    fun getSystemDynamicColors(context: Context): ResolvedWidgetColors {
        val isDark = isSystemDark(context)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val surface = colorFromRes(
                context,
                if (isDark) android.R.color.system_neutral1_900 else android.R.color.system_neutral1_50,
                if (isDark) "#18211E" else "#F2F7F4"
            )
            val card = colorFromRes(
                context,
                if (isDark) android.R.color.system_neutral1_800 else android.R.color.system_neutral1_0,
                if (isDark) "#222E29" else "#FFFFFF"
            )
            val accent = colorFromRes(
                context,
                if (isDark) android.R.color.system_accent1_200 else android.R.color.system_accent1_600,
                if (isDark) "#72C19E" else "#368263"
            )
            val accentSoft = colorFromRes(
                context,
                if (isDark) android.R.color.system_accent2_700 else android.R.color.system_accent2_100,
                if (isDark) "#263B32" else "#DBEFE3"
            )
            val onAccent = colorFromRes(
                context,
                if (isDark) android.R.color.system_accent1_900 else android.R.color.system_accent1_0,
                if (isDark) "#0E1F17" else "#FFFFFF"
            )
            val ink = colorFromRes(
                context,
                if (isDark) android.R.color.system_neutral1_50 else android.R.color.system_neutral1_900,
                if (isDark) "#EEF5F0" else "#182620"
            )
            val secondary = colorFromRes(
                context,
                if (isDark) android.R.color.system_neutral2_200 else android.R.color.system_neutral2_600,
                if (isDark) "#9FB8AB" else "#526D61"
            )
            val border = colorFromRes(
                context,
                if (isDark) android.R.color.system_neutral2_700 else android.R.color.system_neutral2_200,
                if (isDark) "#32473E" else "#C9DFD2"
            )
            val danger = Color.parseColor(if (isDark) "#F28B82" else "#C53929")
            val dangerSoft = Color.parseColor(if (isDark) "#3D2120" else "#FCE8E6")
            val amber = Color.parseColor(if (isDark) "#F0A073" else "#C66432")
            return ResolvedWidgetColors(
                isDark = isDark,
                surface = surface,
                surfaceAlt = blend(surface, card, 0.45f),
                card = card,
                accent = accent,
                accentSoft = accentSoft,
                onAccent = onAccent,
                ink = ink,
                secondary = secondary,
                border = border,
                danger = danger,
                dangerSoft = dangerSoft,
                amber = amber
            )
        }
        return presetColors("matcha", isDark)
    }

    fun getSystemDynamicPaletteMap(context: Context): Map<String, Any> {
        val c = getSystemDynamicColors(context)
        fun hex(color: Int): String = String.format("#%06X", 0xFFFFFF and color)
        return mapOf(
            "isDark" to c.isDark,
            "surface" to hex(c.surface),
            "card" to hex(c.card),
            "accent" to hex(c.accent),
            "accentSoft" to hex(c.accentSoft),
            "onAccent" to hex(c.onAccent),
            "ink" to hex(c.ink),
            "secondary" to hex(c.secondary),
            "border" to hex(c.border)
        )
    }

    private fun presetColors(presetId: String, isDark: Boolean): ResolvedWidgetColors {
        val tuple = when (presetId) {
            "peach" -> if (isDark)
                arrayOf("#221A16", "#2E241F", "#F0A073", "#412C23", "#2A150C", "#FAF0EA", "#CBB2A5", "#4A362E")
            else
                arrayOf("#FDF6F2", "#FFFFFF", "#CF6E3C", "#FAE3D6", "#FFFFFF", "#2C1C16", "#785D52", "#EED0C1")
            "lavender" -> if (isDark)
                arrayOf("#1B1924", "#262333", "#B49FF5", "#342D4A", "#1B1430", "#F2EFFB", "#B4ACC9", "#403956")
            else
                arrayOf("#F6F4FC", "#FFFFFF", "#6C52BF", "#E8E1FA", "#FFFFFF", "#221D34", "#625B7A", "#DAD2F2")
            "sky" -> if (isDark)
                arrayOf("#151F26", "#1F2B35", "#72BCE4", "#253A4A", "#0D1F2B", "#EEF6FA", "#A1BACB", "#304453")
            else
                arrayOf("#F2F7FB", "#FFFFFF", "#287AA8", "#D9EEF9", "#FFFFFF", "#152530", "#516C7E", "#C9DFED")
            "terracotta" -> if (isDark)
                arrayOf("#201917", "#2C2320", "#DF7F54", "#3E281F", "#FFFFFF", "#F4ECE8", "#B8AAA2", "#453630")
            else
                arrayOf("#FAF3EE", "#FFFFFF", "#C2592E", "#F6DFD3", "#FFFFFF", "#2B1E19", "#745F55", "#E8D0C4")
            "charcoal" -> if (isDark)
                arrayOf("#191B1E", "#23262A", "#5EA398", "#1D2F2D", "#FFFFFF", "#ECEAE4", "#A09E98", "#303438")
            else
                arrayOf("#F5F4F0", "#FFFFFD", "#3D7C72", "#E4F0ED", "#FFFFFF", "#1C1E20", "#525558", "#DAD6CE")
            else -> if (isDark)
                arrayOf("#18211E", "#222E29", "#72C19E", "#263B32", "#0E1F17", "#EEF5F0", "#9FB8AB", "#32473E")
            else
                arrayOf("#F2F7F4", "#FFFFFF", "#368263", "#DBEFE3", "#FFFFFF", "#182620", "#526D61", "#C9DFD2")
        }
        val surface = Color.parseColor(tuple[0])
        val card = Color.parseColor(tuple[1])
        return ResolvedWidgetColors(
            isDark = isDark,
            surface = surface,
            surfaceAlt = blend(surface, card, 0.4f),
            card = card,
            accent = Color.parseColor(tuple[2]),
            accentSoft = Color.parseColor(tuple[3]),
            onAccent = Color.parseColor(tuple[4]),
            ink = Color.parseColor(tuple[5]),
            secondary = Color.parseColor(tuple[6]),
            border = Color.parseColor(tuple[7]),
            danger = Color.parseColor(if (isDark) "#F28B82" else "#C53929"),
            dangerSoft = Color.parseColor(if (isDark) "#3D2120" else "#FCE8E6"),
            amber = Color.parseColor(if (isDark) "#F0A073" else "#C66432")
        )
    }

    fun resolveColorsForWidget(
        context: Context,
        config: JSONObject?,
        snapshot: JSONObject?
    ): ResolvedWidgetColors {
        val colorMode = config?.optString("colorMode", "system") ?: "system"
        val appTheme = snapshot?.optString("appTheme", "") ?: ""
        val isDark = if (colorMode == "system") {
            isSystemDark(context)
        } else if (appTheme.isNotEmpty()) {
            appTheme == "dark"
        } else {
            isSystemDark(context)
        }

        return when (colorMode) {
            "system" -> getSystemDynamicColors(context)
            "app" -> {
                if (isDark) {
                    val surface = Color.parseColor("#1D2024")
                    val card = Color.parseColor("#25292E")
                    ResolvedWidgetColors(
                        isDark = true,
                        surface = surface,
                        surfaceAlt = blend(surface, card, 0.4f),
                        card = card,
                        accent = Color.parseColor("#5EA398"),
                        accentSoft = Color.parseColor("#1D2F2D"),
                        onAccent = Color.WHITE,
                        ink = Color.parseColor("#ECEAE4"),
                        secondary = Color.parseColor("#A2A09A"),
                        border = Color.parseColor("#32363C"),
                        danger = Color.parseColor("#F28B82"),
                        dangerSoft = Color.parseColor("#3D2120"),
                        amber = Color.parseColor("#E08256")
                    )
                } else {
                    val surface = Color.parseColor("#FFFFFF")
                    val card = Color.parseColor("#F6F4EF")
                    ResolvedWidgetColors(
                        isDark = false,
                        surface = surface,
                        surfaceAlt = blend(surface, card, 0.4f),
                        card = card,
                        accent = Color.parseColor("#3D7C72"),
                        accentSoft = Color.parseColor("#E4F0ED"),
                        onAccent = Color.WHITE,
                        ink = Color.parseColor("#1C1E20"),
                        secondary = Color.parseColor("#525558"),
                        border = Color.parseColor("#DDD8CF"),
                        danger = Color.parseColor("#C53929"),
                        dangerSoft = Color.parseColor("#FCE8E6"),
                        amber = Color.parseColor("#C65D31")
                    )
                }
            }
            "custom" -> {
                val base = presetColors("charcoal", isDark)
                val rawHex = config?.optString("customAccent", "#72C19E") ?: "#72C19E"
                val accent = try {
                    Color.parseColor(rawHex)
                } catch (_: Exception) {
                    base.accent
                }
                val soft = Color.argb(
                    if (isDark) 62 else 40,
                    Color.red(accent),
                    Color.green(accent),
                    Color.blue(accent)
                )
                base.copy(accent = accent, accentSoft = soft)
            }
            else -> {
                val presetId = config?.optString("presetId", "matcha") ?: "matcha"
                presetColors(presetId, isDark)
            }
        }
    }

    fun cornerDp(cornerStyle: String): Float = when (cornerStyle) {
        "crisp" -> 12f
        "bubbly" -> 28f
        else -> 20f
    }

    fun mascotEmoji(mascotId: String): String = when (mascotId) {
        "sprout" -> "🌱"
        "kitty" -> "🐱"
        "sparkles" -> "✦"
        "notebook" -> "📓"
        "cloud" -> "☁️"
        else -> ""
    }

    fun filterLabel(filterId: String, tag: String = ""): String = when (filterId) {
        "overdue" -> "Overdue"
        "high" -> "High"
        "active" -> "All"
        "tag" -> if (tag.isNotBlank()) "#\${tag.removePrefix("#")}" else "Tag"
        else -> "Today"
    }

    fun withAlpha(color: Int, percent: Int): Int {
        val clamped = percent.coerceIn(0, 100)
        val alpha = ((clamped / 100f) * 255f).roundToInt()
        return Color.argb(alpha, Color.red(color), Color.green(color), Color.blue(color))
    }

    fun selectTasksForWidget(
        allTasks: JSONArray,
        filter: String,
        filterTag: String,
        todayIso: String
    ): List<JSONObject> {
        val active = mutableListOf<JSONObject>()
        for (i in 0 until allTasks.length()) {
            val item = allTasks.optJSONObject(i) ?: continue
            if (!item.optBoolean("is_done", false)) {
                active.add(item)
            }
        }
        val filtered = when (filter) {
            "today_overdue" -> {
                val urgent = active.filter { t ->
                    val due = t.optString("due_date", "")
                    t.optBoolean("is_overdue", false) || due.isBlank() ||
                        (todayIso.isNotBlank() && due.take(10) <= todayIso)
                }
                if (urgent.isNotEmpty()) urgent else active
            }
            "overdue" -> active.filter { it.optBoolean("is_overdue", false) }
            "high" -> active.filter { it.optString("priority", "") == "high" }
            "tag" -> {
                val needle = filterTag.trim().removePrefix("#").lowercase()
                if (needle.isBlank()) active else active.filter { t ->
                    val tags = t.optJSONArray("tags") ?: return@filter false
                    var hit = false
                    for (j in 0 until tags.length()) {
                        if (tags.optString(j, "").lowercase() == needle) {
                            hit = true
                            break
                        }
                    }
                    hit
                }
            }
            else -> active
        }
        return filtered
    }

    fun createRoundedCardBitmap(
        widthDp: Int,
        heightDp: Int,
        cornerDp: Float,
        fillColor: Int,
        fillColorBottom: Int,
        borderColor: Int,
        opacityPercent: Int,
        strokeDp: Float = 1f
    ): Bitmap {
        val scale = 2f
        val safeW = max(48f, widthDp.toFloat())
        val safeH = max(32f, heightDp.toFloat())
        val pxW = (safeW * scale).roundToInt().coerceIn(64, 1400)
        val pxH = (safeH * scale).roundToInt().coerceIn(48, 1200)
        val bitmap = Bitmap.createBitmap(pxW, pxH, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val inset = max(1f, strokeDp * scale * 0.6f)
        val rect = RectF(inset, inset, pxW - inset, pxH - inset)
        val r = min(cornerDp * scale, min(rect.width(), rect.height()) / 2f)

        val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        fillPaint.shader = LinearGradient(
            0f, 0f, 0f, pxH.toFloat(),
            withAlpha(fillColor, opacityPercent),
            withAlpha(fillColorBottom, opacityPercent),
            Shader.TileMode.CLAMP
        )
        canvas.drawRoundRect(rect, r, r, fillPaint)

        val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        borderPaint.style = Paint.Style.STROKE
        borderPaint.strokeWidth = strokeDp * scale
        borderPaint.color = withAlpha(borderColor, (opacityPercent * 0.92f).roundToInt())
        canvas.drawRoundRect(rect, r, r, borderPaint)
        return bitmap
    }

    fun createSolidPillBitmap(
        widthDp: Int,
        heightDp: Int,
        cornerDp: Float,
        fillColor: Int,
        borderColor: Int = Color.TRANSPARENT,
        strokeDp: Float = 1f
    ): Bitmap {
        val scale = 2f
        val pxW = (max(20f, widthDp.toFloat()) * scale).roundToInt().coerceIn(24, 1000)
        val pxH = (max(16f, heightDp.toFloat()) * scale).roundToInt().coerceIn(20, 400)
        val bitmap = Bitmap.createBitmap(pxW, pxH, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val inset = if (borderColor != Color.TRANSPARENT) strokeDp * scale * 0.6f else 0f
        val rect = RectF(inset, inset, pxW - inset, pxH - inset)
        val r = min(cornerDp * scale, rect.height() / 2f)

        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        paint.color = fillColor
        canvas.drawRoundRect(rect, r, r, paint)

        if (borderColor != Color.TRANSPARENT) {
            val bp = Paint(Paint.ANTI_ALIAS_FLAG)
            bp.style = Paint.Style.STROKE
            bp.strokeWidth = strokeDp * scale
            bp.color = borderColor
            canvas.drawRoundRect(rect, r, r, bp)
        }
        return bitmap
    }

    fun createProgressBarBitmap(
        widthDp: Int,
        heightDp: Int,
        fraction: Float,
        fillColor: Int,
        trackColor: Int
    ): Bitmap {
        val scale = 2f
        val pxW = (max(60f, widthDp.toFloat()) * scale).roundToInt().coerceIn(100, 1200)
        val pxH = (max(4f, heightDp.toFloat()) * scale).roundToInt().coerceIn(8, 32)
        val bitmap = Bitmap.createBitmap(pxW, pxH, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val radius = pxH / 2f

        val trackPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        trackPaint.color = trackColor
        canvas.drawRoundRect(RectF(0f, 0f, pxW.toFloat(), pxH.toFloat()), radius, radius, trackPaint)

        val clamped = fraction.coerceIn(0f, 1f)
        if (clamped > 0.01f) {
            val fillW = max(pxH.toFloat(), pxW * clamped)
            val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG)
            fillPaint.color = fillColor
            canvas.drawRoundRect(RectF(0f, 0f, fillW, pxH.toFloat()), radius, radius, fillPaint)
        }
        return bitmap
    }

    fun createRingBitmap(
        sizeDp: Int,
        fraction: Float,
        accentColor: Int,
        trackColor: Int,
        strokeDp: Float = 8f
    ): Bitmap {
        val scale = 2.5f
        val px = (max(48f, sizeDp.toFloat()) * scale).roundToInt().coerceIn(120, 420)
        val strokePx = strokeDp * scale
        val bitmap = Bitmap.createBitmap(px, px, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val pad = strokePx / 2f + 2f
        val rect = RectF(pad, pad, px - pad, px - pad)

        val trackPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        trackPaint.style = Paint.Style.STROKE
        trackPaint.strokeWidth = strokePx
        trackPaint.color = trackColor
        canvas.drawOval(rect, trackPaint)

        val sweep = (fraction.coerceIn(0f, 1f) * 360f)
        if (sweep > 1f) {
            val arcPaint = Paint(Paint.ANTI_ALIAS_FLAG)
            arcPaint.style = Paint.Style.STROKE
            arcPaint.strokeCap = Paint.Cap.ROUND
            arcPaint.strokeWidth = strokePx
            arcPaint.color = accentColor
            canvas.drawArc(rect, -90f, sweep, false, arcPaint)
        }
        return bitmap
    }

    fun createCheckboxBitmap(
        checked: Boolean,
        accentColor: Int,
        borderColor: Int,
        onAccentColor: Int
    ): Bitmap {
        val px = 48
        val bitmap = Bitmap.createBitmap(px, px, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val rect = RectF(4f, 4f, px - 4f, px - 4f)
        val radius = 12f

        val p = Paint(Paint.ANTI_ALIAS_FLAG)
        if (checked) {
            p.style = Paint.Style.FILL
            p.color = accentColor
            canvas.drawRoundRect(rect, radius, radius, p)

            val check = Paint(Paint.ANTI_ALIAS_FLAG)
            check.style = Paint.Style.STROKE
            check.strokeWidth = 5f
            check.strokeCap = Paint.Cap.ROUND
            check.strokeJoin = Paint.Join.ROUND
            check.color = onAccentColor
            val path = Path()
            path.moveTo(14f, 24.5f)
            path.lineTo(21f, 31.5f)
            path.lineTo(34f, 16.5f)
            canvas.drawPath(path, check)
        } else {
            p.style = Paint.Style.STROKE
            p.strokeWidth = 4f
            p.color = borderColor
            canvas.drawRoundRect(rect, radius, radius, p)
        }
        return bitmap
    }

    fun updateAllWidgets(context: Context) {
        val manager = AppWidgetManager.getInstance(context)
        val providers = listOf(
            ComponentName(context, LarperTasksWidgetProvider::class.java) to LarperTasksWidgetProvider::updateWidget,
            ComponentName(context, LarperCaptureWidgetProvider::class.java) to LarperCaptureWidgetProvider::updateWidget,
            ComponentName(context, LarperNoteWidgetProvider::class.java) to LarperNoteWidgetProvider::updateWidget,
            ComponentName(context, LarperStatsWidgetProvider::class.java) to LarperStatsWidgetProvider::updateWidget
        )
        for ((component, updater) in providers) {
            val ids = manager.getAppWidgetIds(component)
            for (id in ids) {
                updater(context, manager, id)
            }
        }
    }
}
`;
}

function larperTasksWidgetProviderKt(packageName) {
  return `package ${packageName}.widgets

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Paint
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.widget.RemoteViews
import ${packageName}.R
import org.json.JSONArray
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

class LarperTasksWidgetProvider : AppWidgetProvider() {

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray
    ) {
        for (id in appWidgetIds) {
            updateWidget(context, appWidgetManager, id)
        }
    }

    override fun onAppWidgetOptionsChanged(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetId: Int,
        newOptions: Bundle
    ) {
        super.onAppWidgetOptionsChanged(context, appWidgetManager, appWidgetId, newOptions)
        updateWidget(context, appWidgetManager, appWidgetId)
    }

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        LarperWidgetPrefs.clearWidgetInstancePrefs(context, appWidgetIds)
    }

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        val manager = AppWidgetManager.getInstance(context)
        when (intent.action) {
            ACTION_TOGGLE_TASK -> {
                val localId = intent.getStringExtra(EXTRA_TASK_LOCAL_ID) ?: return
                LarperWidgetPrefs.recordPendingToggle(context, localId)
                LarperWidgetPrefs.updateAllWidgets(context)
                LarperWidgetPrefs.enqueueImmediateBackgroundSync(context)
            }
            ACTION_SNOOZE_TASK -> {
                val localId = intent.getStringExtra(EXTRA_TASK_LOCAL_ID) ?: return
                LarperWidgetPrefs.recordPendingSnoozeToday(context, localId)
                LarperWidgetPrefs.updateAllWidgets(context)
                LarperWidgetPrefs.enqueueImmediateBackgroundSync(context)
            }
            ACTION_CYCLE_FILTER -> {
                val appWidgetId = intent.getIntExtra(
                    AppWidgetManager.EXTRA_APPWIDGET_ID,
                    AppWidgetManager.INVALID_APPWIDGET_ID
                )
                if (appWidgetId != AppWidgetManager.INVALID_APPWIDGET_ID) {
                    val snap = LarperWidgetPrefs.getSnapshot(context)
                    val cfg = snap?.optJSONObject("configs")?.optJSONObject("tasks")
                    val defaultFilter = cfg?.optString("filter", "today_overdue") ?: "today_overdue"
                    LarperWidgetPrefs.cycleWidgetFilter(context, appWidgetId, defaultFilter)
                    updateWidget(context, manager, appWidgetId)
                }
            }
            ACTION_SYNC_NOW -> {
                LarperWidgetPrefs.recordPendingSyncNow(context)
                LarperWidgetPrefs.updateAllWidgets(context)
                LarperWidgetPrefs.enqueueImmediateBackgroundSync(context)
            }
        }
    }

    companion object {
        const val ACTION_TOGGLE_TASK = "${packageName}.ACTION_TOGGLE_TASK"
        const val ACTION_SNOOZE_TASK = "${packageName}.ACTION_SNOOZE_TASK"
        const val ACTION_CYCLE_FILTER = "${packageName}.ACTION_CYCLE_FILTER"
        const val ACTION_SYNC_NOW = "${packageName}.ACTION_SYNC_NOW"
        const val EXTRA_TASK_LOCAL_ID = "task_local_id"

        private val ROW_IDS = intArrayOf(
            R.id.task_row_0, R.id.task_row_1, R.id.task_row_2, R.id.task_row_3,
            R.id.task_row_4, R.id.task_row_5, R.id.task_row_6, R.id.task_row_7
        )
        private val ROW_BG_IDS = intArrayOf(
            R.id.task_row_bg_0, R.id.task_row_bg_1, R.id.task_row_bg_2, R.id.task_row_bg_3,
            R.id.task_row_bg_4, R.id.task_row_bg_5, R.id.task_row_bg_6, R.id.task_row_bg_7
        )
        private val PRIORITY_IDS = intArrayOf(
            R.id.task_priority_0, R.id.task_priority_1, R.id.task_priority_2, R.id.task_priority_3,
            R.id.task_priority_4, R.id.task_priority_5, R.id.task_priority_6, R.id.task_priority_7
        )
        private val CHECK_IDS = intArrayOf(
            R.id.task_check_0, R.id.task_check_1, R.id.task_check_2, R.id.task_check_3,
            R.id.task_check_4, R.id.task_check_5, R.id.task_check_6, R.id.task_check_7
        )
        private val TITLE_IDS = intArrayOf(
            R.id.task_title_0, R.id.task_title_1, R.id.task_title_2, R.id.task_title_3,
            R.id.task_title_4, R.id.task_title_5, R.id.task_title_6, R.id.task_title_7
        )
        private val DUE_IDS = intArrayOf(
            R.id.task_due_0, R.id.task_due_1, R.id.task_due_2, R.id.task_due_3,
            R.id.task_due_4, R.id.task_due_5, R.id.task_due_6, R.id.task_due_7
        )
        private val SNOOZE_IDS = intArrayOf(
            R.id.task_snooze_0, R.id.task_snooze_1, R.id.task_snooze_2, R.id.task_snooze_3,
            R.id.task_snooze_4, R.id.task_snooze_5, R.id.task_snooze_6, R.id.task_snooze_7
        )

        private fun deepLinkIntent(context: Context, uriStr: String, reqCode: Int): PendingIntent {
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

        private fun broadcastIntent(
            context: Context,
            action: String,
            reqCode: Int,
            appWidgetId: Int,
            localId: String? = null
        ): PendingIntent {
            val intent = Intent(context, LarperTasksWidgetProvider::class.java).apply {
                this.action = action
                putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
                if (localId != null) {
                    putExtra(EXTRA_TASK_LOCAL_ID, localId)
                }
            }
            return PendingIntent.getBroadcast(
                context,
                reqCode,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }

        fun updateWidget(context: Context, manager: AppWidgetManager, appWidgetId: Int) {
            val views = RemoteViews(context.packageName, R.layout.larper_tasks_widget)
            val snap = LarperWidgetPrefs.getSnapshot(context)
            val cfg = snap?.optJSONObject("configs")?.optJSONObject("tasks")
            val colors = LarperWidgetPrefs.resolveColorsForWidget(context, cfg, snap)
            val bounds = LarperWidgetPrefs.getWidgetBoundsDp(context, manager, appWidgetId, 280, 180)

            val cornerDp = LarperWidgetPrefs.cornerDp(cfg?.optString("cornerStyle", "soft") ?: "soft")
            val opacity = cfg?.optInt("opacityPercent", 96) ?: 96
            val mascotId = cfg?.optString("mascot", "none") ?: "none"
            val mascot = LarperWidgetPrefs.mascotEmoji(mascotId)
            val baseTitle = cfg?.optString("title", "Today") ?: "Today"
            val density = cfg?.optString("density", "cozy") ?: "cozy"
            val isCompact = density == "compact" || bounds.heightDp < 150
            val isNarrow = bounds.widthDp < 230

            val defaultFilter = cfg?.optString("filter", "today_overdue") ?: "today_overdue"
            val filterTag = cfg?.optString("filterTag", "") ?: ""
            val activeFilter = LarperWidgetPrefs.getWidgetFilterOverride(context, appWidgetId, defaultFilter)

            val showProgress = (cfg?.optBoolean("showProgress", true) ?: true) && bounds.heightDp >= 125
            val tapToToggle = cfg?.optBoolean("tapToToggle", true) ?: true
            val showPriority = cfg?.optBoolean("showPriority", true) ?: true
            val showSnooze = (cfg?.optBoolean("showSnooze", true) ?: true) && !isNarrow
            val showFilterCycle = (cfg?.optBoolean("showFilterCycle", true) ?: true) && !isNarrow
            val showSyncButton = (cfg?.optBoolean("showSyncButton", true) ?: true) && !isNarrow
            val configMaxItems = (cfg?.optInt("maxItems", 6) ?: 6).coerceIn(1, 8)

            // Responsive row limit based on actual launcher height
            val headerReserve = if (showProgress) 66 else 52
            val rowHeightDp = if (isCompact) 30 else 36
            val fitRows = max(1, ((bounds.heightDp - headerReserve) / rowHeightDp))
            val maxItems = min(ROW_IDS.size, min(configMaxItems, fitRows))

            // Crisp aspect-matched card background
            val bgBitmap = LarperWidgetPrefs.createRoundedCardBitmap(
                widthDp = bounds.widthDp,
                heightDp = bounds.heightDp,
                cornerDp = cornerDp,
                fillColor = colors.surface,
                fillColorBottom = colors.surfaceAlt,
                borderColor = colors.border,
                opacityPercent = opacity
            )
            views.setImageViewBitmap(R.id.tasks_bg_image, bgBitmap)

            val headerTitle = if (mascot.isNotEmpty()) "\$mascot \$baseTitle" else baseTitle
            views.setTextViewText(R.id.tasks_header_title, headerTitle)
            views.setTextColor(R.id.tasks_header_title, colors.ink)

            val stats = snap?.optJSONObject("stats")
            val activeCount = stats?.optInt("activeCount", 0) ?: 0
            val overdueCount = stats?.optInt("overdueCount", 0) ?: 0
            val completedCount = stats?.optInt("completedCount", 0) ?: 0
            val pendingSync = stats?.optInt("pendingSyncCount", 0) ?: 0
            val subtitle = when {
                pendingSync > 0 -> "\$activeCount left · \$pendingSync queued"
                overdueCount > 0 -> "\$activeCount left · \$overdueCount overdue"
                else -> "\$activeCount left"
            }
            views.setTextViewText(R.id.tasks_header_sub, subtitle)
            views.setTextColor(
                R.id.tasks_header_sub,
                if (overdueCount > 0) colors.danger else colors.secondary
            )
            views.setViewVisibility(R.id.tasks_header_sub, if (bounds.widthDp < 185) View.GONE else View.VISIBLE)

            val reqBase = (appWidgetId and 0x7FFF) * 100
            views.setOnClickPendingIntent(
                R.id.tasks_header_title_group,
                deepLinkIntent(context, "larper://tasks", reqBase + 1)
            )

            // Filter cycle pill
            if (showFilterCycle) {
                views.setViewVisibility(R.id.tasks_filter_group, View.VISIBLE)
                views.setViewVisibility(R.id.tasks_filter_chip, View.VISIBLE)
                views.setTextViewText(R.id.tasks_filter_chip, LarperWidgetPrefs.filterLabel(activeFilter, filterTag))
                views.setTextColor(R.id.tasks_filter_chip, colors.accent)
                views.setImageViewBitmap(
                    R.id.tasks_filter_bg,
                    LarperWidgetPrefs.createSolidPillBitmap(68, 22, 11f, colors.accentSoft)
                )
                views.setViewVisibility(R.id.tasks_filter_bg, View.VISIBLE)
                views.setOnClickPendingIntent(
                    R.id.tasks_filter_group,
                    broadcastIntent(context, ACTION_CYCLE_FILTER, reqBase + 2, appWidgetId)
                )
            } else {
                views.setViewVisibility(R.id.tasks_filter_group, View.GONE)
            }

            // Sync button
            if (showSyncButton) {
                views.setViewVisibility(R.id.tasks_btn_sync, View.VISIBLE)
                views.setInt(R.id.tasks_btn_sync, "setColorFilter", if (pendingSync > 0) colors.amber else colors.secondary)
                views.setOnClickPendingIntent(
                    R.id.tasks_btn_sync,
                    broadcastIntent(context, ACTION_SYNC_NOW, reqBase + 3, appWidgetId)
                )
            } else {
                views.setViewVisibility(R.id.tasks_btn_sync, View.GONE)
            }

            // Calendar button
            if (!isNarrow) {
                views.setViewVisibility(R.id.tasks_btn_calendar, View.VISIBLE)
                views.setInt(R.id.tasks_btn_calendar, "setColorFilter", colors.secondary)
                views.setOnClickPendingIntent(
                    R.id.tasks_btn_calendar,
                    deepLinkIntent(context, "larper://tasks?view=calendar", reqBase + 4)
                )
            } else {
                views.setViewVisibility(R.id.tasks_btn_calendar, View.GONE)
            }

            // Quick Add button
            views.setImageViewBitmap(
                R.id.tasks_btn_add_bg,
                LarperWidgetPrefs.createSolidPillBitmap(28, 28, 10f, colors.accent)
            )
            views.setInt(R.id.tasks_btn_add_icon, "setColorFilter", colors.onAccent)
            views.setOnClickPendingIntent(
                R.id.tasks_btn_add_group,
                deepLinkIntent(context, "larper://capture?mode=task", reqBase + 5)
            )

            // Crisp progress bar
            if (showProgress) {
                val total = activeCount + completedCount
                val frac = if (total > 0) completedCount.toFloat() / total.toFloat() else 0f
                val pct = (frac * 100f).roundToInt()
                views.setViewVisibility(R.id.tasks_progress_row, View.VISIBLE)
                views.setImageViewBitmap(
                    R.id.tasks_progress_bar,
                    LarperWidgetPrefs.createProgressBarBitmap(
                        widthDp = max(80, bounds.widthDp - 64),
                        heightDp = 6,
                        fraction = frac,
                        fillColor = colors.accent,
                        trackColor = colors.accentSoft
                    )
                )
                views.setTextViewText(R.id.tasks_progress_label, "\$pct%")
                views.setTextColor(R.id.tasks_progress_label, colors.secondary)
            } else {
                views.setViewVisibility(R.id.tasks_progress_row, View.GONE)
            }

            // Pick tasks from allTasks feed (supports instant on-widget filter cycling)
            val allArr = snap?.optJSONArray("allTasks") ?: snap?.optJSONArray("tasks") ?: JSONArray()
            val todayIso = snap?.optString("todayIso", "") ?: ""
            val selected = LarperWidgetPrefs.selectTasksForWidget(allArr, activeFilter, filterTag, todayIso)
            val shown = min(selected.size, maxItems)

            if (shown == 0) {
                views.setViewVisibility(R.id.tasks_empty_text, View.VISIBLE)
                val emptyMsg = when (activeFilter) {
                    "overdue" -> "No overdue tasks"
                    "high" -> "No high-priority tasks"
                    else -> "All caught up"
                }
                views.setTextViewText(R.id.tasks_empty_text, emptyMsg)
                views.setTextColor(R.id.tasks_empty_text, colors.secondary)
            } else {
                views.setViewVisibility(R.id.tasks_empty_text, View.GONE)
            }

            val rowWidthDp = max(100, bounds.widthDp - 24)
            for (i in ROW_IDS.indices) {
                if (i < shown) {
                    val t = selected[i]
                    val localId = t.optString("local_id", "")
                    val title = t.optString("title", "Task")
                    val isDone = t.optBoolean("is_done", false)
                    val isOverdue = t.optBoolean("is_overdue", false) && !isDone
                    val dueLabel = t.optString("due_label", "")
                    val priority = t.optString("priority", "")

                    views.setViewVisibility(ROW_IDS[i], View.VISIBLE)
                    views.setImageViewBitmap(
                        ROW_BG_IDS[i],
                        LarperWidgetPrefs.createSolidPillBitmap(
                            widthDp = rowWidthDp,
                            heightDp = rowHeightDp - 4,
                            cornerDp = min(14f, cornerDp * 0.55f),
                            fillColor = if (isOverdue) colors.dangerSoft else colors.card,
                            borderColor = if (isOverdue) LarperWidgetPrefs.withAlpha(colors.danger, 45) else LarperWidgetPrefs.withAlpha(colors.border, 55),
                            strokeDp = 0.8f
                        )
                    )

                    // Priority indicator bar
                    if (showPriority && (priority == "high" || priority == "medium" || priority == "low")) {
                        val pColor = when (priority) {
                            "high" -> colors.danger
                            "medium" -> colors.amber
                            else -> colors.accent
                        }
                        views.setViewVisibility(PRIORITY_IDS[i], View.VISIBLE)
                        views.setInt(PRIORITY_IDS[i], "setBackgroundColor", pColor)
                    } else {
                        views.setViewVisibility(PRIORITY_IDS[i], View.INVISIBLE)
                    }

                    // Crisp checkbox bitmap
                    views.setImageViewBitmap(
                        CHECK_IDS[i],
                        LarperWidgetPrefs.createCheckboxBitmap(
                            checked = isDone,
                            accentColor = colors.accent,
                            borderColor = if (isOverdue) colors.danger else colors.secondary,
                            onAccentColor = colors.onAccent
                        )
                    )

                    // Title with strikethrough when completed
                    views.setTextViewText(TITLE_IDS[i], title)
                    views.setTextColor(TITLE_IDS[i], if (isDone) colors.secondary else colors.ink)
                    val flags = if (isDone) Paint.STRIKE_THRU_TEXT_FLAG or Paint.ANTI_ALIAS_FLAG else Paint.ANTI_ALIAS_FLAG
                    views.setInt(TITLE_IDS[i], "setPaintFlags", flags)

                    if (dueLabel.isNotBlank() && !isNarrow) {
                        views.setViewVisibility(DUE_IDS[i], View.VISIBLE)
                        views.setTextViewText(DUE_IDS[i], dueLabel)
                        views.setTextColor(DUE_IDS[i], if (isOverdue) colors.danger else colors.secondary)
                    } else {
                        views.setViewVisibility(DUE_IDS[i], View.GONE)
                    }

                    // One-tap Snooze to Today on overdue tasks
                    if (showSnooze && isOverdue && localId.isNotBlank()) {
                        views.setViewVisibility(SNOOZE_IDS[i], View.VISIBLE)
                        views.setTextViewText(SNOOZE_IDS[i], "Today")
                        views.setTextColor(SNOOZE_IDS[i], colors.accent)
                        views.setOnClickPendingIntent(
                            SNOOZE_IDS[i],
                            broadcastIntent(context, ACTION_SNOOZE_TASK, reqBase + 40 + i, appWidgetId, localId)
                        )
                    } else {
                        views.setViewVisibility(SNOOZE_IDS[i], View.GONE)
                    }

                    if (tapToToggle && localId.isNotBlank()) {
                        views.setOnClickPendingIntent(
                            CHECK_IDS[i],
                            broadcastIntent(context, ACTION_TOGGLE_TASK, reqBase + 20 + i, appWidgetId, localId)
                        )
                    } else {
                        views.setOnClickPendingIntent(
                            CHECK_IDS[i],
                            deepLinkIntent(context, "larper://task/\${Uri.encode(localId)}", reqBase + 20 + i)
                        )
                    }
                    views.setOnClickPendingIntent(
                        TITLE_IDS[i],
                        deepLinkIntent(context, "larper://task/\${Uri.encode(localId)}", reqBase + 60 + i)
                    )
                } else {
                    views.setViewVisibility(ROW_IDS[i], View.GONE)
                }
            }

            manager.updateAppWidget(appWidgetId, views)
        }
    }
}
`;
}

function larperCaptureWidgetProviderKt(packageName) {
  return `package ${packageName}.widgets

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.widget.RemoteViews
import ${packageName}.R
import kotlin.math.max
import kotlin.math.min

class LarperCaptureWidgetProvider : AppWidgetProvider() {

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray
    ) {
        for (id in appWidgetIds) {
            updateWidget(context, appWidgetManager, id)
        }
    }

    override fun onAppWidgetOptionsChanged(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetId: Int,
        newOptions: Bundle
    ) {
        super.onAppWidgetOptionsChanged(context, appWidgetManager, appWidgetId, newOptions)
        updateWidget(context, appWidgetManager, appWidgetId)
    }

    companion object {
        private fun deepLinkIntent(context: Context, uriStr: String, reqCode: Int): PendingIntent {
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

        fun updateWidget(context: Context, manager: AppWidgetManager, appWidgetId: Int) {
            val views = RemoteViews(context.packageName, R.layout.larper_capture_widget)
            val snap = LarperWidgetPrefs.getSnapshot(context)
            val cfg = snap?.optJSONObject("configs")?.optJSONObject("capture")
            val colors = LarperWidgetPrefs.resolveColorsForWidget(context, cfg, snap)
            val bounds = LarperWidgetPrefs.getWidgetBoundsDp(context, manager, appWidgetId, 280, 120)

            val cornerDp = LarperWidgetPrefs.cornerDp(cfg?.optString("cornerStyle", "soft") ?: "soft")
            val opacity = cfg?.optInt("opacityPercent", 96) ?: 96
            val mascotId = cfg?.optString("mascot", "none") ?: "none"
            val mascot = LarperWidgetPrefs.mascotEmoji(mascotId)
            val baseTitle = cfg?.optString("title", "Quick capture") ?: "Quick capture"
            val prompt = cfg?.optString("promptText", "Add a note or task...") ?: "Add a note or task..."
            val showTask = cfg?.optBoolean("showTaskButton", true) ?: true
            val showNote = cfg?.optBoolean("showNoteButton", true) ?: true
            val showAsk = cfg?.optBoolean("showAskButton", true) ?: true
            val isShort = bounds.heightDp < 96
            val isNarrow = bounds.widthDp < 230

            views.setImageViewBitmap(
                R.id.capture_bg_image,
                LarperWidgetPrefs.createRoundedCardBitmap(
                    widthDp = bounds.widthDp,
                    heightDp = bounds.heightDp,
                    cornerDp = cornerDp,
                    fillColor = colors.surface,
                    fillColorBottom = colors.surfaceAlt,
                    borderColor = colors.border,
                    opacityPercent = opacity
                )
            )

            val title = if (mascot.isNotEmpty()) "\$mascot \$baseTitle" else baseTitle
            views.setTextViewText(R.id.capture_title, title)
            views.setTextColor(R.id.capture_title, colors.ink)

            val stats = snap?.optJSONObject("stats")
            val active = stats?.optInt("activeCount", 0) ?: 0
            val overdue = stats?.optInt("overdueCount", 0) ?: 0
            val statsText = if (overdue > 0) "\$active active · \$overdue due" else "\$active active"
            views.setTextViewText(R.id.capture_stats, statsText)
            views.setTextColor(R.id.capture_stats, if (overdue > 0) colors.danger else colors.secondary)
            views.setViewVisibility(R.id.capture_stats, if (isNarrow) View.GONE else View.VISIBLE)

            views.setTextViewText(R.id.capture_prompt, prompt)
            views.setTextColor(R.id.capture_prompt, colors.secondary)
            views.setViewVisibility(R.id.capture_prompt, if (isShort) View.GONE else View.VISIBLE)

            val reqBase = (appWidgetId and 0x7FFF) * 100
            views.setOnClickPendingIntent(
                R.id.capture_header_group,
                deepLinkIntent(context, "larper://capture?mode=note", reqBase + 1)
            )

            val pillCorner = min(14f, cornerDp * 0.6f)
            val btnCount = listOf(showTask, showNote, showAsk).count { it }.coerceAtLeast(1)
            val btnWidthDp = max(56, (bounds.widthDp - 32) / btnCount)

            if (showNote) {
                views.setViewVisibility(R.id.capture_btn_note, View.VISIBLE)
                views.setImageViewBitmap(
                    R.id.capture_btn_note_bg,
                    LarperWidgetPrefs.createSolidPillBitmap(btnWidthDp, 38, pillCorner, colors.accent)
                )
                views.setInt(R.id.capture_btn_note_icon, "setColorFilter", colors.onAccent)
                views.setTextColor(R.id.capture_btn_note_text, colors.onAccent)
                views.setViewVisibility(R.id.capture_btn_note_text, if (bounds.widthDp < 180) View.GONE else View.VISIBLE)
                views.setOnClickPendingIntent(
                    R.id.capture_btn_note,
                    deepLinkIntent(context, "larper://capture?mode=note", reqBase + 2)
                )
            } else {
                views.setViewVisibility(R.id.capture_btn_note, View.GONE)
            }

            if (showTask) {
                views.setViewVisibility(R.id.capture_btn_task, View.VISIBLE)
                views.setImageViewBitmap(
                    R.id.capture_btn_task_bg,
                    LarperWidgetPrefs.createSolidPillBitmap(btnWidthDp, 38, pillCorner, colors.accentSoft, colors.border, 0.8f)
                )
                views.setInt(R.id.capture_btn_task_icon, "setColorFilter", colors.ink)
                views.setTextColor(R.id.capture_btn_task_text, colors.ink)
                views.setViewVisibility(R.id.capture_btn_task_text, if (bounds.widthDp < 180) View.GONE else View.VISIBLE)
                views.setOnClickPendingIntent(
                    R.id.capture_btn_task,
                    deepLinkIntent(context, "larper://capture?mode=task", reqBase + 3)
                )
            } else {
                views.setViewVisibility(R.id.capture_btn_task, View.GONE)
            }

            if (showAsk) {
                views.setViewVisibility(R.id.capture_btn_ask, View.VISIBLE)
                views.setImageViewBitmap(
                    R.id.capture_btn_ask_bg,
                    LarperWidgetPrefs.createSolidPillBitmap(btnWidthDp, 38, pillCorner, colors.card, colors.border, 0.8f)
                )
                views.setInt(R.id.capture_btn_ask_icon, "setColorFilter", colors.ink)
                views.setTextColor(R.id.capture_btn_ask_text, colors.ink)
                views.setViewVisibility(R.id.capture_btn_ask_text, if (bounds.widthDp < 180) View.GONE else View.VISIBLE)
                views.setOnClickPendingIntent(
                    R.id.capture_btn_ask,
                    deepLinkIntent(context, "larper://ask", reqBase + 4)
                )
            } else {
                views.setViewVisibility(R.id.capture_btn_ask, View.GONE)
            }

            manager.updateAppWidget(appWidgetId, views)
        }
    }
}
`;
}

function larperNoteWidgetProviderKt(packageName) {
  return `package ${packageName}.widgets

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.widget.RemoteViews
import ${packageName}.R
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.max
import kotlin.math.min

class LarperNoteWidgetProvider : AppWidgetProvider() {

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray
    ) {
        for (id in appWidgetIds) {
            updateWidget(context, appWidgetManager, id)
        }
    }

    override fun onAppWidgetOptionsChanged(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetId: Int,
        newOptions: Bundle
    ) {
        super.onAppWidgetOptionsChanged(context, appWidgetManager, appWidgetId, newOptions)
        updateWidget(context, appWidgetManager, appWidgetId)
    }

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        LarperWidgetPrefs.clearWidgetInstancePrefs(context, appWidgetIds)
    }

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        val action = intent.action ?: return
        if (action == ACTION_NOTE_PREV || action == ACTION_NOTE_NEXT) {
            val appWidgetId = intent.getIntExtra(
                AppWidgetManager.EXTRA_APPWIDGET_ID,
                AppWidgetManager.INVALID_APPWIDGET_ID
            )
            if (appWidgetId == AppWidgetManager.INVALID_APPWIDGET_ID) return
            val snap = LarperWidgetPrefs.getSnapshot(context)
            val notesArr = snap?.optJSONArray("recentNotes")
            val count = notesArr?.length() ?: 0
            if (count > 1) {
                LarperWidgetPrefs.shiftNoteIndex(
                    context,
                    appWidgetId,
                    if (action == ACTION_NOTE_NEXT) 1 else -1,
                    count
                )
            }
            updateWidget(context, AppWidgetManager.getInstance(context), appWidgetId)
        }
    }

    companion object {
        const val ACTION_NOTE_PREV = "${packageName}.ACTION_NOTE_PREV"
        const val ACTION_NOTE_NEXT = "${packageName}.ACTION_NOTE_NEXT"

        private fun deepLinkIntent(context: Context, uriStr: String, reqCode: Int): PendingIntent {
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

        private fun broadcastIntent(
            context: Context,
            action: String,
            reqCode: Int,
            appWidgetId: Int
        ): PendingIntent {
            val intent = Intent(context, LarperNoteWidgetProvider::class.java).apply {
                this.action = action
                putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
            }
            return PendingIntent.getBroadcast(
                context,
                reqCode,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }

        fun updateWidget(context: Context, manager: AppWidgetManager, appWidgetId: Int) {
            val views = RemoteViews(context.packageName, R.layout.larper_note_widget)
            val snap = LarperWidgetPrefs.getSnapshot(context)
            val cfg = snap?.optJSONObject("configs")?.optJSONObject("note")
            val colors = LarperWidgetPrefs.resolveColorsForWidget(context, cfg, snap)
            val bounds = LarperWidgetPrefs.getWidgetBoundsDp(context, manager, appWidgetId, 260, 150)

            val cornerDp = LarperWidgetPrefs.cornerDp(cfg?.optString("cornerStyle", "soft") ?: "soft")
            val opacity = cfg?.optInt("opacityPercent", 96) ?: 96
            val mascotId = cfg?.optString("mascot", "none") ?: "none"
            val mascot = LarperWidgetPrefs.mascotEmoji(mascotId)
            val baseTitle = cfg?.optString("title", "Recent note") ?: "Recent note"
            val showTags = cfg?.optBoolean("showTags", true) ?: true
            val showPager = cfg?.optBoolean("showPager", true) ?: true
            val cfgMaxLines = (cfg?.optInt("maxLines", 5) ?: 5).coerceIn(2, 10)
            val fitLines = max(2, ((bounds.heightDp - 88) / 18))
            val effectiveMaxLines = min(cfgMaxLines, fitLines)

            views.setImageViewBitmap(
                R.id.note_bg_image,
                LarperWidgetPrefs.createRoundedCardBitmap(
                    widthDp = bounds.widthDp,
                    heightDp = bounds.heightDp,
                    cornerDp = cornerDp,
                    fillColor = colors.surface,
                    fillColorBottom = colors.surfaceAlt,
                    borderColor = colors.border,
                    opacityPercent = opacity
                )
            )

            views.setImageViewBitmap(
                R.id.note_card_bg,
                LarperWidgetPrefs.createSolidPillBitmap(
                    widthDp = max(80, bounds.widthDp - 24),
                    heightDp = max(56, bounds.heightDp - 52),
                    cornerDp = min(16f, cornerDp * 0.65f),
                    fillColor = colors.card,
                    borderColor = LarperWidgetPrefs.withAlpha(colors.border, 60),
                    strokeDp = 0.8f
                )
            )

            val notesArr = snap?.optJSONArray("recentNotes")
            val fallbackNote = snap?.optJSONObject("pinnedNote")
            val noteCount = if (notesArr != null && notesArr.length() > 0) notesArr.length() else if (fallbackNote != null) 1 else 0
            val activeIdx = if (noteCount > 0) LarperWidgetPrefs.getNoteIndex(context, appWidgetId) % noteCount else 0
            val note: JSONObject? = when {
                notesArr != null && notesArr.length() > 0 -> notesArr.optJSONObject(activeIdx)
                else -> fallbackNote
            }

            val header = if (mascot.isNotEmpty()) "\$mascot \$baseTitle" else baseTitle
            views.setTextViewText(R.id.note_header_label, header)
            views.setTextColor(R.id.note_header_label, colors.accent)

            val reqBase = (appWidgetId and 0x7FFF) * 100
            if (showPager && noteCount > 1 && bounds.widthDp >= 180) {
                views.setViewVisibility(R.id.note_pager_group, View.VISIBLE)
                views.setTextViewText(R.id.note_pager_label, "\${activeIdx + 1}/\$noteCount")
                views.setTextColor(R.id.note_pager_label, colors.secondary)
                views.setInt(R.id.note_btn_prev, "setColorFilter", colors.secondary)
                views.setInt(R.id.note_btn_next, "setColorFilter", colors.secondary)
                views.setOnClickPendingIntent(
                    R.id.note_btn_prev,
                    broadcastIntent(context, ACTION_NOTE_PREV, reqBase + 1, appWidgetId)
                )
                views.setOnClickPendingIntent(
                    R.id.note_btn_next,
                    broadcastIntent(context, ACTION_NOTE_NEXT, reqBase + 2, appWidgetId)
                )
            } else {
                views.setViewVisibility(R.id.note_pager_group, View.GONE)
            }

            if (note != null) {
                val localId = note.optString("local_id", "")
                val title = note.optString("title", "Untitled")
                val excerpt = note.optString("excerpt", "")
                val updatedLabel = note.optString("updatedLabel", "")
                val tagsArr: JSONArray = note.optJSONArray("tags") ?: JSONArray()

                views.setTextViewText(R.id.note_title, title)
                views.setTextColor(R.id.note_title, colors.ink)
                views.setTextViewText(R.id.note_excerpt, excerpt.ifBlank { "Tap to open note" })
                views.setTextColor(R.id.note_excerpt, colors.secondary)
                views.setInt(R.id.note_excerpt, "setMaxLines", effectiveMaxLines)
                views.setTextViewText(R.id.note_time, updatedLabel)
                views.setTextColor(R.id.note_time, colors.secondary)

                if (showTags && tagsArr.length() > 0 && bounds.heightDp >= 120) {
                    val sb = StringBuilder()
                    for (i in 0 until min(3, tagsArr.length())) {
                        if (i > 0) sb.append("  ")
                        sb.append("#").append(tagsArr.optString(i, ""))
                    }
                    views.setViewVisibility(R.id.note_tags, View.VISIBLE)
                    views.setTextViewText(R.id.note_tags, sb.toString())
                    views.setTextColor(R.id.note_tags, colors.accent)
                } else {
                    views.setViewVisibility(R.id.note_tags, View.GONE)
                }

                views.setOnClickPendingIntent(
                    R.id.note_body_group,
                    deepLinkIntent(context, "larper://note/\${Uri.encode(localId)}", reqBase + 3)
                )
            } else {
                views.setTextViewText(R.id.note_title, "No note pinned")
                views.setTextColor(R.id.note_title, colors.ink)
                views.setTextViewText(R.id.note_excerpt, "Open LARPer to create or pin a note.")
                views.setTextColor(R.id.note_excerpt, colors.secondary)
                views.setTextViewText(R.id.note_time, "")
                views.setViewVisibility(R.id.note_tags, View.GONE)
                views.setOnClickPendingIntent(
                    R.id.note_body_group,
                    deepLinkIntent(context, "larper://notes", reqBase + 3)
                )
            }

            manager.updateAppWidget(appWidgetId, views)
        }
    }
}
`;
}

function larperStatsWidgetProviderKt(packageName) {
  return `package ${packageName}.widgets

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.widget.RemoteViews
import ${packageName}.R
import kotlin.math.min
import kotlin.math.roundToInt

class LarperStatsWidgetProvider : AppWidgetProvider() {

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray
    ) {
        for (id in appWidgetIds) {
            updateWidget(context, appWidgetManager, id)
        }
    }

    override fun onAppWidgetOptionsChanged(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetId: Int,
        newOptions: Bundle
    ) {
        super.onAppWidgetOptionsChanged(context, appWidgetManager, appWidgetId, newOptions)
        updateWidget(context, appWidgetManager, appWidgetId)
    }

    companion object {
        private fun deepLinkIntent(context: Context, uriStr: String, reqCode: Int): PendingIntent {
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

        fun updateWidget(context: Context, manager: AppWidgetManager, appWidgetId: Int) {
            val views = RemoteViews(context.packageName, R.layout.larper_stats_widget)
            val snap = LarperWidgetPrefs.getSnapshot(context)
            val cfg = snap?.optJSONObject("configs")?.optJSONObject("stats")
            val colors = LarperWidgetPrefs.resolveColorsForWidget(context, cfg, snap)
            val bounds = LarperWidgetPrefs.getWidgetBoundsDp(context, manager, appWidgetId, 160, 160)

            val cornerDp = LarperWidgetPrefs.cornerDp(cfg?.optString("cornerStyle", "soft") ?: "soft")
            val opacity = cfg?.optInt("opacityPercent", 96) ?: 96
            val mascotId = cfg?.optString("mascot", "none") ?: "none"
            val mascot = LarperWidgetPrefs.mascotEmoji(mascotId)
            val baseTitle = cfg?.optString("title", "Pulse") ?: "Pulse"
            val showOverduePill = cfg?.optBoolean("showOverduePill", true) ?: true
            val showQuickAdd = cfg?.optBoolean("showQuickAdd", true) ?: true
            val showSyncState = cfg?.optBoolean("showSyncState", true) ?: true

            views.setImageViewBitmap(
                R.id.stats_bg_image,
                LarperWidgetPrefs.createRoundedCardBitmap(
                    widthDp = bounds.widthDp,
                    heightDp = bounds.heightDp,
                    cornerDp = cornerDp,
                    fillColor = colors.surface,
                    fillColorBottom = colors.surfaceAlt,
                    borderColor = colors.border,
                    opacityPercent = opacity
                )
            )

            val stats = snap?.optJSONObject("stats")
            val active = stats?.optInt("activeCount", 0) ?: 0
            val overdue = stats?.optInt("overdueCount", 0) ?: 0
            val completed = stats?.optInt("completedCount", 0) ?: 0
            val pending = stats?.optInt("pendingSyncCount", 0) ?: 0
            val total = active + completed
            val frac = if (total > 0) completed.toFloat() / total.toFloat() else 0f
            val pct = (frac * 100f).roundToInt()

            val header = if (mascot.isNotEmpty()) "\$mascot \$baseTitle" else baseTitle
            views.setTextViewText(R.id.stats_title, header)
            views.setTextColor(R.id.stats_title, colors.ink)

            val ringSizeDp = min(bounds.widthDp, bounds.heightDp).coerceIn(110, 220) - 62
            views.setImageViewBitmap(
                R.id.stats_ring_image,
                LarperWidgetPrefs.createRingBitmap(
                    sizeDp = ringSizeDp.coerceAtLeast(56),
                    fraction = frac,
                    accentColor = colors.accent,
                    trackColor = colors.accentSoft,
                    strokeDp = 8f
                )
            )
            views.setTextViewText(R.id.stats_ring_pct, "\$pct%")
            views.setTextColor(R.id.stats_ring_pct, colors.ink)
            views.setTextViewText(R.id.stats_ring_sub, "\$active left")
            views.setTextColor(R.id.stats_ring_sub, colors.secondary)

            val reqBase = (appWidgetId and 0x7FFF) * 100
            views.setOnClickPendingIntent(
                R.id.stats_root,
                deepLinkIntent(context, "larper://tasks", reqBase + 1)
            )

            if (showOverduePill && overdue > 0) {
                views.setViewVisibility(R.id.stats_overdue_group, View.VISIBLE)
                views.setImageViewBitmap(
                    R.id.stats_overdue_bg,
                    LarperWidgetPrefs.createSolidPillBitmap(74, 22, 11f, colors.dangerSoft)
                )
                views.setTextViewText(R.id.stats_overdue_text, "\$overdue overdue")
                views.setTextColor(R.id.stats_overdue_text, colors.danger)
            } else if (showSyncState) {
                views.setViewVisibility(R.id.stats_overdue_group, View.VISIBLE)
                views.setImageViewBitmap(
                    R.id.stats_overdue_bg,
                    LarperWidgetPrefs.createSolidPillBitmap(74, 22, 11f, colors.accentSoft)
                )
                val syncLabel = if (pending > 0) "\$pending queued" else "Synced"
                views.setTextViewText(R.id.stats_overdue_text, syncLabel)
                views.setTextColor(R.id.stats_overdue_text, if (pending > 0) colors.amber else colors.accent)
            } else {
                views.setViewVisibility(R.id.stats_overdue_group, View.GONE)
            }

            if (showQuickAdd) {
                views.setViewVisibility(R.id.stats_add_group, View.VISIBLE)
                views.setImageViewBitmap(
                    R.id.stats_add_bg,
                    LarperWidgetPrefs.createSolidPillBitmap(28, 28, 10f, colors.accent)
                )
                views.setInt(R.id.stats_add_icon, "setColorFilter", colors.onAccent)
                views.setOnClickPendingIntent(
                    R.id.stats_add_group,
                    deepLinkIntent(context, "larper://capture?mode=task", reqBase + 2)
                )
            } else {
                views.setViewVisibility(R.id.stats_add_group, View.GONE)
            }

            manager.updateAppWidget(appWidgetId, views)
        }
    }
}
`;
}

function larperWidgetModuleKt(packageName) {
  return `package ${packageName}.widgets

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.os.Build
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class LarperWidgetModule(private val ctx: ReactApplicationContext) :
    ReactContextBaseJavaModule(ctx) {

    override fun getName(): String = "LarperWidgetModule"

    @ReactMethod
    fun syncWidgetSnapshot(snapshotJson: String, promise: Promise) {
        try {
            LarperWidgetPrefs.saveSnapshot(ctx, snapshotJson)
            LarperWidgetPrefs.updateAllWidgets(ctx)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("WIDGET_SYNC_ERROR", e)
        }
    }

    @ReactMethod
    fun refreshAllWidgets(promise: Promise) {
        try {
            LarperWidgetPrefs.updateAllWidgets(ctx)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("WIDGET_REFRESH_ERROR", e)
        }
    }

    @ReactMethod
    fun consumePendingToggles(promise: Promise) {
        try {
            promise.resolve(LarperWidgetPrefs.consumePendingToggles(ctx))
        } catch (e: Exception) {
            promise.resolve("[]")
        }
    }

    @ReactMethod
    fun consumePendingActions(promise: Promise) {
        try {
            promise.resolve(LarperWidgetPrefs.consumePendingActions(ctx))
        } catch (e: Exception) {
            promise.resolve("[]")
        }
    }

    @ReactMethod
    fun getSystemDynamicPalette(promise: Promise) {
        try {
            val map = LarperWidgetPrefs.getSystemDynamicPaletteMap(ctx)
            val result = Arguments.createMap()
            for ((k, v) in map) {
                when (v) {
                    is Boolean -> result.putBoolean(k, v)
                    is String -> result.putString(k, v)
                }
            }
            promise.resolve(result)
        } catch (_: Exception) {
            promise.resolve(null)
        }
    }

    @ReactMethod
    fun requestPinWidget(kind: String, promise: Promise) {
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
                promise.resolve(false)
                return
            }
            val manager = AppWidgetManager.getInstance(ctx)
            if (!manager.isRequestPinAppWidgetSupported) {
                promise.resolve(false)
                return
            }
            val cls = when (kind) {
                "capture" -> LarperCaptureWidgetProvider::class.java
                "note" -> LarperNoteWidgetProvider::class.java
                "stats" -> LarperStatsWidgetProvider::class.java
                else -> LarperTasksWidgetProvider::class.java
            }
            val component = ComponentName(ctx, cls)
            val ok = manager.requestPinAppWidget(component, null, null)
            promise.resolve(ok)
        } catch (_: Exception) {
            promise.resolve(false)
        }
    }
}
`;
}

function larperWidgetPackageKt(packageName) {
  return `package ${packageName}.widgets

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class LarperWidgetPackage : ReactPackage {
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
        return listOf(LarperWidgetModule(reactContext))
    }

    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> {
        return emptyList()
    }
}
`;
}

// ── Crisp Vector Drawable Icons ──────────────────────────────────────────────

const IC_PLUS_XML = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="20dp"
    android:height="20dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#FFFFFF"
        android:pathData="M11,5h2v6h6v2h-6v6h-2v-6H5v-2h6z" />
</vector>
`;

const IC_CALENDAR_XML = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="20dp"
    android:height="20dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:strokeColor="#FFFFFF"
        android:strokeWidth="2"
        android:strokeLineCap="round"
        android:strokeLineJoin="round"
        android:fillColor="@android:color/transparent"
        android:pathData="M5,5h14a2,2 0 0,1 2,2v12a2,2 0 0,1 -2,2H5a2,2 0 0,1 -2,-2V7a2,2 0 0,1 2,-2zM16,3v4M8,3v4M3,10h18" />
</vector>
`;

const IC_SYNC_XML = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="20dp"
    android:height="20dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:strokeColor="#FFFFFF"
        android:strokeWidth="2"
        android:strokeLineCap="round"
        android:strokeLineJoin="round"
        android:fillColor="@android:color/transparent"
        android:pathData="M21,12a9,9 0 0,1 -15.36,6.36L3,16M3,12a9,9 0 0,1 15.36,-6.36L21,8M21,3v5h-5M3,21v-5h5" />
</vector>
`;

const IC_NOTE_XML = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="20dp"
    android:height="20dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:strokeColor="#FFFFFF"
        android:strokeWidth="2"
        android:strokeLineCap="round"
        android:strokeLineJoin="round"
        android:fillColor="@android:color/transparent"
        android:pathData="M14,3H7a2,2 0 0,0 -2,2v14a2,2 0 0,0 2,2h10a2,2 0 0,0 2,-2V8zM14,3v5h5M9,13h6M9,17h4" />
</vector>
`;

const IC_TASK_XML = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="20dp"
    android:height="20dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:strokeColor="#FFFFFF"
        android:strokeWidth="2"
        android:strokeLineCap="round"
        android:strokeLineJoin="round"
        android:fillColor="@android:color/transparent"
        android:pathData="M5,12l4,4 10,-10" />
</vector>
`;

const IC_SPARK_XML = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="20dp"
    android:height="20dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#FFFFFF"
        android:pathData="M12,2l2.2,6.8L21,11l-6.8,2.2L12,20l-2.2,-6.8L3,11l6.8,-2.2z" />
</vector>
`;

const IC_CHEVRON_LEFT_XML = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="18dp"
    android:height="18dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:strokeColor="#FFFFFF"
        android:strokeWidth="2.4"
        android:strokeLineCap="round"
        android:strokeLineJoin="round"
        android:fillColor="@android:color/transparent"
        android:pathData="M15,6l-6,6 6,6" />
</vector>
`;

const IC_CHEVRON_RIGHT_XML = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="18dp"
    android:height="18dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:strokeColor="#FFFFFF"
        android:strokeWidth="2.4"
        android:strokeLineCap="round"
        android:strokeLineJoin="round"
        android:fillColor="@android:color/transparent"
        android:pathData="M9,6l6,6 -6,6" />
</vector>
`;

const ROUNDED_BOX_XML = `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
    <corners android:radius="16dp" />
    <solid android:color="#222E29" />
</shape>
`;

const PILL_BOX_XML = `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
    <corners android:radius="20dp" />
    <solid android:color="#72C19E" />
</shape>
`;

// ── Widget Info XMLs ─────────────────────────────────────────────────────────

const TASKS_INFO_XML = `<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
    android:minWidth="250dp"
    android:minHeight="130dp"
    android:minResizeWidth="180dp"
    android:minResizeHeight="100dp"
    android:targetCellWidth="4"
    android:targetCellHeight="3"
    android:resizeMode="horizontal|vertical"
    android:updatePeriodMillis="1800000"
    android:initialLayout="@layout/larper_tasks_widget"
    android:previewLayout="@layout/larper_tasks_widget"
    android:widgetCategory="home_screen" />
`;

const CAPTURE_INFO_XML = `<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
    android:minWidth="250dp"
    android:minHeight="96dp"
    android:minResizeWidth="160dp"
    android:minResizeHeight="64dp"
    android:targetCellWidth="4"
    android:targetCellHeight="2"
    android:resizeMode="horizontal|vertical"
    android:updatePeriodMillis="3600000"
    android:initialLayout="@layout/larper_capture_widget"
    android:previewLayout="@layout/larper_capture_widget"
    android:widgetCategory="home_screen" />
`;

const NOTE_INFO_XML = `<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
    android:minWidth="200dp"
    android:minHeight="110dp"
    android:minResizeWidth="150dp"
    android:minResizeHeight="96dp"
    android:targetCellWidth="4"
    android:targetCellHeight="2"
    android:resizeMode="horizontal|vertical"
    android:updatePeriodMillis="1800000"
    android:initialLayout="@layout/larper_note_widget"
    android:previewLayout="@layout/larper_note_widget"
    android:widgetCategory="home_screen" />
`;

const STATS_INFO_XML = `<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
    android:minWidth="120dp"
    android:minHeight="120dp"
    android:minResizeWidth="110dp"
    android:minResizeHeight="110dp"
    android:targetCellWidth="2"
    android:targetCellHeight="2"
    android:resizeMode="horizontal|vertical"
    android:updatePeriodMillis="1800000"
    android:initialLayout="@layout/larper_stats_widget"
    android:previewLayout="@layout/larper_stats_widget"
    android:widgetCategory="home_screen" />
`;

// ── Responsive Layout XMLs ───────────────────────────────────────────────────

function buildTaskRowXml(i) {
  return `
            <FrameLayout
                android:id="@+id/task_row_${i}"
                android:layout_width="match_parent"
                android:layout_height="wrap_content"
                android:layout_marginTop="4dp"
                android:visibility="gone">

                <ImageView
                    android:id="@+id/task_row_bg_${i}"
                    android:layout_width="match_parent"
                    android:layout_height="match_parent"
                    android:scaleType="fitXY" />

                <LinearLayout
                    android:layout_width="match_parent"
                    android:layout_height="wrap_content"
                    android:gravity="center_vertical"
                    android:minHeight="32dp"
                    android:orientation="horizontal"
                    android:paddingLeft="6dp"
                    android:paddingTop="5dp"
                    android:paddingRight="8dp"
                    android:paddingBottom="5dp">

                    <ImageView
                        android:id="@+id/task_priority_${i}"
                        android:layout_width="3dp"
                        android:layout_height="18dp"
                        android:layout_marginRight="6dp"
                        android:visibility="invisible" />

                    <ImageView
                        android:id="@+id/task_check_${i}"
                        android:layout_width="20dp"
                        android:layout_height="20dp"
                        android:padding="1dp"
                        android:scaleType="fitCenter" />

                    <TextView
                        android:id="@+id/task_title_${i}"
                        android:layout_width="0dp"
                        android:layout_height="wrap_content"
                        android:layout_marginLeft="8dp"
                        android:layout_weight="1"
                        android:ellipsize="end"
                        android:maxLines="1"
                        android:textColor="#EEF5F0"
                        android:textSize="12.5sp"
                        android:textStyle="normal" />

                    <TextView
                        android:id="@+id/task_due_${i}"
                        android:layout_width="wrap_content"
                        android:layout_height="wrap_content"
                        android:layout_marginLeft="6dp"
                        android:maxLines="1"
                        android:textColor="#9FB8AB"
                        android:textSize="10.5sp" />

                    <TextView
                        android:id="@+id/task_snooze_${i}"
                        android:layout_width="wrap_content"
                        android:layout_height="wrap_content"
                        android:layout_marginLeft="6dp"
                        android:paddingLeft="6dp"
                        android:paddingTop="2dp"
                        android:paddingRight="6dp"
                        android:paddingBottom="2dp"
                        android:text="Today"
                        android:textColor="#72C19E"
                        android:textSize="10sp"
                        android:textStyle="bold"
                        android:visibility="gone" />
                </LinearLayout>
            </FrameLayout>`;
}

const TASKS_LAYOUT_XML = `<?xml version="1.0" encoding="utf-8"?>
<FrameLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:id="@+id/tasks_root"
    android:layout_width="match_parent"
    android:layout_height="match_parent">

    <ImageView
        android:id="@+id/tasks_bg_image"
        android:layout_width="match_parent"
        android:layout_height="match_parent"
        android:scaleType="fitXY" />

    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="match_parent"
        android:orientation="vertical"
        android:padding="12dp">

        <LinearLayout
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:gravity="center_vertical"
            android:orientation="horizontal">

            <LinearLayout
                android:id="@+id/tasks_header_title_group"
                android:layout_width="0dp"
                android:layout_height="wrap_content"
                android:layout_weight="1"
                android:orientation="vertical">

                <TextView
                    android:id="@+id/tasks_header_title"
                    android:layout_width="wrap_content"
                    android:layout_height="wrap_content"
                    android:ellipsize="end"
                    android:maxLines="1"
                    android:text="Today"
                    android:textColor="#EEF5F0"
                    android:textSize="14sp"
                    android:textStyle="bold" />

                <TextView
                    android:id="@+id/tasks_header_sub"
                    android:layout_width="wrap_content"
                    android:layout_height="wrap_content"
                    android:maxLines="1"
                    android:text="0 left"
                    android:textColor="#9FB8AB"
                    android:textSize="10.5sp" />
            </LinearLayout>

            <FrameLayout
                android:id="@+id/tasks_filter_group"
                android:layout_width="wrap_content"
                android:layout_height="24dp"
                android:layout_marginRight="6dp">

                <ImageView
                    android:id="@+id/tasks_filter_bg"
                    android:layout_width="match_parent"
                    android:layout_height="match_parent"
                    android:scaleType="fitXY" />

                <TextView
                    android:id="@+id/tasks_filter_chip"
                    android:layout_width="wrap_content"
                    android:layout_height="match_parent"
                    android:gravity="center"
                    android:paddingLeft="9dp"
                    android:paddingRight="9dp"
                    android:text="Today"
                    android:textColor="#72C19E"
                    android:textSize="10.5sp"
                    android:textStyle="bold" />
            </FrameLayout>

            <ImageView
                android:id="@+id/tasks_btn_sync"
                android:layout_width="24dp"
                android:layout_height="24dp"
                android:layout_marginRight="4dp"
                android:padding="4dp"
                android:scaleType="fitCenter"
                android:src="@drawable/larper_ic_sync" />

            <ImageView
                android:id="@+id/tasks_btn_calendar"
                android:layout_width="24dp"
                android:layout_height="24dp"
                android:layout_marginRight="6dp"
                android:padding="4dp"
                android:scaleType="fitCenter"
                android:src="@drawable/larper_ic_calendar" />

            <FrameLayout
                android:id="@+id/tasks_btn_add_group"
                android:layout_width="28dp"
                android:layout_height="28dp">

                <ImageView
                    android:id="@+id/tasks_btn_add_bg"
                    android:layout_width="match_parent"
                    android:layout_height="match_parent"
                    android:scaleType="fitXY" />

                <ImageView
                    android:id="@+id/tasks_btn_add_icon"
                    android:layout_width="16dp"
                    android:layout_height="16dp"
                    android:layout_gravity="center"
                    android:src="@drawable/larper_ic_plus" />
            </FrameLayout>
        </LinearLayout>

        <LinearLayout
            android:id="@+id/tasks_progress_row"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:layout_marginTop="7dp"
            android:layout_marginBottom="3dp"
            android:gravity="center_vertical"
            android:orientation="horizontal">

            <ImageView
                android:id="@+id/tasks_progress_bar"
                android:layout_width="0dp"
                android:layout_height="6dp"
                android:layout_weight="1"
                android:scaleType="fitXY" />

            <TextView
                android:id="@+id/tasks_progress_label"
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:layout_marginLeft="8dp"
                android:text="0%"
                android:textColor="#9FB8AB"
                android:textSize="10sp"
                android:textStyle="bold" />
        </LinearLayout>

        <TextView
            android:id="@+id/tasks_empty_text"
            android:layout_width="match_parent"
            android:layout_height="0dp"
            android:layout_weight="1"
            android:gravity="center"
            android:text="All caught up"
            android:textColor="#9FB8AB"
            android:textSize="12sp"
            android:visibility="gone" />

        <LinearLayout
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:orientation="vertical">${[0, 1, 2, 3, 4, 5, 6, 7].map(buildTaskRowXml).join("")}
        </LinearLayout>
    </LinearLayout>
</FrameLayout>
`;

const CAPTURE_LAYOUT_XML = `<?xml version="1.0" encoding="utf-8"?>
<FrameLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:layout_width="match_parent"
    android:layout_height="match_parent">

    <ImageView
        android:id="@+id/capture_bg_image"
        android:layout_width="match_parent"
        android:layout_height="match_parent"
        android:scaleType="fitXY" />

    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="match_parent"
        android:gravity="center_vertical"
        android:orientation="vertical"
        android:padding="12dp">

        <LinearLayout
            android:id="@+id/capture_header_group"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:gravity="center_vertical"
            android:orientation="horizontal">

            <TextView
                android:id="@+id/capture_title"
                android:layout_width="0dp"
                android:layout_height="wrap_content"
                android:layout_weight="1"
                android:ellipsize="end"
                android:maxLines="1"
                android:text="Quick capture"
                android:textColor="#EEF5F0"
                android:textSize="14sp"
                android:textStyle="bold" />

            <TextView
                android:id="@+id/capture_stats"
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:text="0 active"
                android:textColor="#9FB8AB"
                android:textSize="10.5sp" />
        </LinearLayout>

        <TextView
            android:id="@+id/capture_prompt"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:layout_marginTop="2dp"
            android:ellipsize="end"
            android:maxLines="1"
            android:text="Add a note or task..."
            android:textColor="#9FB8AB"
            android:textSize="11.5sp" />

        <LinearLayout
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:layout_marginTop="9dp"
            android:orientation="horizontal">

            <FrameLayout
                android:id="@+id/capture_btn_note"
                android:layout_width="0dp"
                android:layout_height="38dp"
                android:layout_marginRight="6dp"
                android:layout_weight="1">

                <ImageView
                    android:id="@+id/capture_btn_note_bg"
                    android:layout_width="match_parent"
                    android:layout_height="match_parent"
                    android:scaleType="fitXY" />

                <LinearLayout
                    android:layout_width="match_parent"
                    android:layout_height="match_parent"
                    android:gravity="center"
                    android:orientation="horizontal">

                    <ImageView
                        android:id="@+id/capture_btn_note_icon"
                        android:layout_width="15dp"
                        android:layout_height="15dp"
                        android:src="@drawable/larper_ic_note" />

                    <TextView
                        android:id="@+id/capture_btn_note_text"
                        android:layout_width="wrap_content"
                        android:layout_height="wrap_content"
                        android:layout_marginLeft="5dp"
                        android:text="Note"
                        android:textColor="#0E1F17"
                        android:textSize="12sp"
                        android:textStyle="bold" />
                </LinearLayout>
            </FrameLayout>

            <FrameLayout
                android:id="@+id/capture_btn_task"
                android:layout_width="0dp"
                android:layout_height="38dp"
                android:layout_marginRight="6dp"
                android:layout_weight="1">

                <ImageView
                    android:id="@+id/capture_btn_task_bg"
                    android:layout_width="match_parent"
                    android:layout_height="match_parent"
                    android:scaleType="fitXY" />

                <LinearLayout
                    android:layout_width="match_parent"
                    android:layout_height="match_parent"
                    android:gravity="center"
                    android:orientation="horizontal">

                    <ImageView
                        android:id="@+id/capture_btn_task_icon"
                        android:layout_width="15dp"
                        android:layout_height="15dp"
                        android:src="@drawable/larper_ic_task" />

                    <TextView
                        android:id="@+id/capture_btn_task_text"
                        android:layout_width="wrap_content"
                        android:layout_height="wrap_content"
                        android:layout_marginLeft="5dp"
                        android:text="Task"
                        android:textColor="#EEF5F0"
                        android:textSize="12sp"
                        android:textStyle="bold" />
                </LinearLayout>
            </FrameLayout>

            <FrameLayout
                android:id="@+id/capture_btn_ask"
                android:layout_width="0dp"
                android:layout_height="38dp"
                android:layout_weight="1">

                <ImageView
                    android:id="@+id/capture_btn_ask_bg"
                    android:layout_width="match_parent"
                    android:layout_height="match_parent"
                    android:scaleType="fitXY" />

                <LinearLayout
                    android:layout_width="match_parent"
                    android:layout_height="match_parent"
                    android:gravity="center"
                    android:orientation="horizontal">

                    <ImageView
                        android:id="@+id/capture_btn_ask_icon"
                        android:layout_width="14dp"
                        android:layout_height="14dp"
                        android:src="@drawable/larper_ic_spark" />

                    <TextView
                        android:id="@+id/capture_btn_ask_text"
                        android:layout_width="wrap_content"
                        android:layout_height="wrap_content"
                        android:layout_marginLeft="5dp"
                        android:text="Ask"
                        android:textColor="#EEF5F0"
                        android:textSize="12sp"
                        android:textStyle="bold" />
                </LinearLayout>
            </FrameLayout>
        </LinearLayout>
    </LinearLayout>
</FrameLayout>
`;

const NOTE_LAYOUT_XML = `<?xml version="1.0" encoding="utf-8"?>
<FrameLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:layout_width="match_parent"
    android:layout_height="match_parent">

    <ImageView
        android:id="@+id/note_bg_image"
        android:layout_width="match_parent"
        android:layout_height="match_parent"
        android:scaleType="fitXY" />

    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="match_parent"
        android:orientation="vertical"
        android:padding="12dp">

        <LinearLayout
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:gravity="center_vertical"
            android:orientation="horizontal">

            <TextView
                android:id="@+id/note_header_label"
                android:layout_width="0dp"
                android:layout_height="wrap_content"
                android:layout_weight="1"
                android:ellipsize="end"
                android:maxLines="1"
                android:text="Recent note"
                android:textColor="#B49FF5"
                android:textSize="11.5sp"
                android:textStyle="bold" />

            <LinearLayout
                android:id="@+id/note_pager_group"
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:gravity="center_vertical"
                android:orientation="horizontal"
                android:visibility="gone">

                <ImageView
                    android:id="@+id/note_btn_prev"
                    android:layout_width="22dp"
                    android:layout_height="22dp"
                    android:padding="3dp"
                    android:src="@drawable/larper_ic_chevron_left" />

                <TextView
                    android:id="@+id/note_pager_label"
                    android:layout_width="wrap_content"
                    android:layout_height="wrap_content"
                    android:layout_marginLeft="2dp"
                    android:layout_marginRight="2dp"
                    android:text="1/1"
                    android:textColor="#B4ACC9"
                    android:textSize="10.5sp"
                    android:textStyle="bold" />

                <ImageView
                    android:id="@+id/note_btn_next"
                    android:layout_width="22dp"
                    android:layout_height="22dp"
                    android:padding="3dp"
                    android:src="@drawable/larper_ic_chevron_right" />
            </LinearLayout>
        </LinearLayout>

        <FrameLayout
            android:id="@+id/note_body_group"
            android:layout_width="match_parent"
            android:layout_height="0dp"
            android:layout_marginTop="6dp"
            android:layout_weight="1">

            <ImageView
                android:id="@+id/note_card_bg"
                android:layout_width="match_parent"
                android:layout_height="match_parent"
                android:scaleType="fitXY" />

            <LinearLayout
                android:layout_width="match_parent"
                android:layout_height="match_parent"
                android:orientation="vertical"
                android:padding="10dp">

                <TextView
                    android:id="@+id/note_title"
                    android:layout_width="match_parent"
                    android:layout_height="wrap_content"
                    android:ellipsize="end"
                    android:maxLines="1"
                    android:text="No note pinned"
                    android:textColor="#F2EFFB"
                    android:textSize="13.5sp"
                    android:textStyle="bold" />

                <TextView
                    android:id="@+id/note_excerpt"
                    android:layout_width="match_parent"
                    android:layout_height="0dp"
                    android:layout_marginTop="4dp"
                    android:layout_weight="1"
                    android:ellipsize="end"
                    android:lineSpacingExtra="1.5dp"
                    android:maxLines="5"
                    android:text="Open LARPer to create or pin a note."
                    android:textColor="#B4ACC9"
                    android:textSize="11.5sp" />

                <LinearLayout
                    android:layout_width="match_parent"
                    android:layout_height="wrap_content"
                    android:layout_marginTop="4dp"
                    android:gravity="center_vertical"
                    android:orientation="horizontal">

                    <TextView
                        android:id="@+id/note_tags"
                        android:layout_width="0dp"
                        android:layout_height="wrap_content"
                        android:layout_weight="1"
                        android:ellipsize="end"
                        android:maxLines="1"
                        android:textColor="#B49FF5"
                        android:textSize="10.5sp"
                        android:textStyle="bold" />

                    <TextView
                        android:id="@+id/note_time"
                        android:layout_width="wrap_content"
                        android:layout_height="wrap_content"
                        android:layout_marginLeft="6dp"
                        android:textColor="#B4ACC9"
                        android:textSize="10sp" />
                </LinearLayout>
            </LinearLayout>
        </FrameLayout>
    </LinearLayout>
</FrameLayout>
`;

const STATS_LAYOUT_XML = `<?xml version="1.0" encoding="utf-8"?>
<FrameLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:id="@+id/stats_root"
    android:layout_width="match_parent"
    android:layout_height="match_parent">

    <ImageView
        android:id="@+id/stats_bg_image"
        android:layout_width="match_parent"
        android:layout_height="match_parent"
        android:scaleType="fitXY" />

    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="match_parent"
        android:gravity="center_horizontal"
        android:orientation="vertical"
        android:padding="12dp">

        <LinearLayout
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:gravity="center_vertical"
            android:orientation="horizontal">

            <TextView
                android:id="@+id/stats_title"
                android:layout_width="0dp"
                android:layout_height="wrap_content"
                android:layout_weight="1"
                android:ellipsize="end"
                android:maxLines="1"
                android:text="Pulse"
                android:textColor="#EEF6FA"
                android:textSize="13sp"
                android:textStyle="bold" />

            <FrameLayout
                android:id="@+id/stats_add_group"
                android:layout_width="28dp"
                android:layout_height="28dp">

                <ImageView
                    android:id="@+id/stats_add_bg"
                    android:layout_width="match_parent"
                    android:layout_height="match_parent"
                    android:scaleType="fitXY" />

                <ImageView
                    android:id="@+id/stats_add_icon"
                    android:layout_width="15dp"
                    android:layout_height="15dp"
                    android:layout_gravity="center"
                    android:src="@drawable/larper_ic_plus" />
            </FrameLayout>
        </LinearLayout>

        <FrameLayout
            android:layout_width="match_parent"
            android:layout_height="0dp"
            android:layout_weight="1">

            <ImageView
                android:id="@+id/stats_ring_image"
                android:layout_width="match_parent"
                android:layout_height="match_parent"
                android:layout_gravity="center"
                android:padding="4dp"
                android:scaleType="fitCenter" />

            <LinearLayout
                android:layout_width="match_parent"
                android:layout_height="match_parent"
                android:gravity="center"
                android:orientation="vertical">

                <TextView
                    android:id="@+id/stats_ring_pct"
                    android:layout_width="wrap_content"
                    android:layout_height="wrap_content"
                    android:text="0%"
                    android:textColor="#EEF6FA"
                    android:textSize="18sp"
                    android:textStyle="bold" />

                <TextView
                    android:id="@+id/stats_ring_sub"
                    android:layout_width="wrap_content"
                    android:layout_height="wrap_content"
                    android:text="0 left"
                    android:textColor="#A1BACB"
                    android:textSize="10.5sp" />
            </LinearLayout>
        </FrameLayout>

        <FrameLayout
            android:id="@+id/stats_overdue_group"
            android:layout_width="wrap_content"
            android:layout_height="22dp"
            android:layout_marginTop="4dp">

            <ImageView
                android:id="@+id/stats_overdue_bg"
                android:layout_width="match_parent"
                android:layout_height="match_parent"
                android:scaleType="fitXY" />

            <TextView
                android:id="@+id/stats_overdue_text"
                android:layout_width="wrap_content"
                android:layout_height="match_parent"
                android:gravity="center"
                android:paddingLeft="10dp"
                android:paddingRight="10dp"
                android:text="Synced"
                android:textColor="#72BCE4"
                android:textSize="10sp"
                android:textStyle="bold" />
        </FrameLayout>
    </LinearLayout>
</FrameLayout>
`;

const withLarperWidgets = (config) => {
  config = withAndroidManifest(config, (cfg) => {
    const pkg = cfg.android?.package || "com.larper.mobile";
    const application = cfg.modResults.manifest.application?.[0];
    if (application) {
      addReceiverIfMissing(
        application,
        ".widgets.LarperTasksWidgetProvider",
        "LARPer • Tasks",
        "@xml/larper_tasks_widget_info",
        [
          `${pkg}.ACTION_TOGGLE_TASK`,
          `${pkg}.ACTION_SNOOZE_TASK`,
          `${pkg}.ACTION_CYCLE_FILTER`,
          `${pkg}.ACTION_SYNC_NOW`,
        ]
      );
      addReceiverIfMissing(
        application,
        ".widgets.LarperCaptureWidgetProvider",
        "LARPer • Quick Capture",
        "@xml/larper_capture_widget_info"
      );
      addReceiverIfMissing(
        application,
        ".widgets.LarperNoteWidgetProvider",
        "LARPer • Note",
        "@xml/larper_note_widget_info",
        [
          `${pkg}.ACTION_NOTE_PREV`,
          `${pkg}.ACTION_NOTE_NEXT`,
        ]
      );
      addReceiverIfMissing(
        application,
        ".widgets.LarperStatsWidgetProvider",
        "LARPer • Pulse",
        "@xml/larper_stats_widget_info"
      );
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
      const importLine = `import ${pkg}.widgets.LarperWidgetPackage`;
      if (!contents.includes(importLine)) {
        contents = contents.replace(
          /package [^\n]+\n/,
          (match) => `${match}\n${importLine}\n`
        );
      }
      if (!contents.includes("LarperWidgetPackage()")) {
        contents = contents.replace(
          /PackageList\(this\)\.packages\.apply\s*\{/,
          (match) => `${match}\n              add(LarperWidgetPackage())`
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

      const javaDir = path.join(androidRoot, "app/src/main/java", pkgPath, "widgets");
      writeFile(path.join(javaDir, "LarperWidgetPrefs.kt"), larperWidgetPrefsKt(pkg));
      writeFile(
        path.join(javaDir, "LarperTasksWidgetProvider.kt"),
        larperTasksWidgetProviderKt(pkg)
      );
      writeFile(
        path.join(javaDir, "LarperCaptureWidgetProvider.kt"),
        larperCaptureWidgetProviderKt(pkg)
      );
      writeFile(
        path.join(javaDir, "LarperNoteWidgetProvider.kt"),
        larperNoteWidgetProviderKt(pkg)
      );
      writeFile(
        path.join(javaDir, "LarperStatsWidgetProvider.kt"),
        larperStatsWidgetProviderKt(pkg)
      );
      writeFile(path.join(javaDir, "LarperWidgetModule.kt"), larperWidgetModuleKt(pkg));
      writeFile(path.join(javaDir, "LarperWidgetPackage.kt"), larperWidgetPackageKt(pkg));

      const resDir = path.join(androidRoot, "app/src/main/res");
      writeFile(path.join(resDir, "drawable/larper_rounded_box.xml"), ROUNDED_BOX_XML);
      writeFile(path.join(resDir, "drawable/larper_pill_box.xml"), PILL_BOX_XML);
      writeFile(path.join(resDir, "drawable/larper_ic_plus.xml"), IC_PLUS_XML);
      writeFile(path.join(resDir, "drawable/larper_ic_calendar.xml"), IC_CALENDAR_XML);
      writeFile(path.join(resDir, "drawable/larper_ic_sync.xml"), IC_SYNC_XML);
      writeFile(path.join(resDir, "drawable/larper_ic_note.xml"), IC_NOTE_XML);
      writeFile(path.join(resDir, "drawable/larper_ic_task.xml"), IC_TASK_XML);
      writeFile(path.join(resDir, "drawable/larper_ic_spark.xml"), IC_SPARK_XML);
      writeFile(path.join(resDir, "drawable/larper_ic_chevron_left.xml"), IC_CHEVRON_LEFT_XML);
      writeFile(path.join(resDir, "drawable/larper_ic_chevron_right.xml"), IC_CHEVRON_RIGHT_XML);

      writeFile(path.join(resDir, "xml/larper_tasks_widget_info.xml"), TASKS_INFO_XML);
      writeFile(path.join(resDir, "xml/larper_capture_widget_info.xml"), CAPTURE_INFO_XML);
      writeFile(path.join(resDir, "xml/larper_note_widget_info.xml"), NOTE_INFO_XML);
      writeFile(path.join(resDir, "xml/larper_stats_widget_info.xml"), STATS_INFO_XML);

      writeFile(path.join(resDir, "layout/larper_tasks_widget.xml"), TASKS_LAYOUT_XML);
      writeFile(path.join(resDir, "layout/larper_capture_widget.xml"), CAPTURE_LAYOUT_XML);
      writeFile(path.join(resDir, "layout/larper_note_widget.xml"), NOTE_LAYOUT_XML);
      writeFile(path.join(resDir, "layout/larper_stats_widget.xml"), STATS_LAYOUT_XML);

      return cfg;
    },
  ]);

  return config;
};

module.exports = withLarperWidgets;
