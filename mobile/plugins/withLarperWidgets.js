const fs = require("fs");
const path = require("path");
const {
  withAndroidManifest,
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
  const exists = application.receiver.some(
    (r) => r.$ && r.$["android:name"] === name
  );
  if (exists) return;

  const actions = [
    { $: { "android:name": "android.appwidget.action.APPWIDGET_UPDATE" } },
    ...extraActions.map((act) => ({ $: { "android:name": act } })),
  ];

  application.receiver.push({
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
  });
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
import android.graphics.Paint
import android.graphics.RectF
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.roundToInt

data class ResolvedWidgetColors(
    val isDark: Boolean,
    val surface: Int,
    val card: Int,
    val accent: Int,
    val accentSoft: Int,
    val onAccent: Int,
    val ink: Int,
    val secondary: Int,
    val border: Int,
    val surfaceHex: String,
    val cardHex: String,
    val accentHex: String,
    val accentSoftHex: String,
    val onAccentHex: String,
    val inkHex: String,
    val secondaryHex: String,
    val borderHex: String
)

object LarperWidgetPrefs {
    private const val PREFS_NAME = "larper_widgets_prefs"
    private const val KEY_SNAPSHOT = "snapshot_json"
    private const val KEY_PENDING_TOGGLES = "pending_toggles_json"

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

    fun recordPendingToggle(context: Context, localId: String) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val raw = prefs.getString(KEY_PENDING_TOGGLES, "[]") ?: "[]"
        val arr = try {
            JSONArray(raw)
        } catch (_: Exception) {
            JSONArray()
        }
        arr.put(localId)

        // Optimistically flip matching task inside snapshot JSON so UI stays instant
        val snap = getSnapshot(context)
        if (snap != null) {
            val tasks = snap.optJSONArray("tasks")
            if (tasks != null) {
                for (i in 0 until tasks.length()) {
                    val item = tasks.optJSONObject(i) ?: continue
                    if (item.optString("local_id") == localId) {
                        val nextDone = !item.optBoolean("is_done", false)
                        item.put("is_done", nextDone)
                    }
                }
                prefs.edit()
                    .putString(KEY_PENDING_TOGGLES, arr.toString())
                    .putString(KEY_SNAPSHOT, snap.toString())
                    .apply()
                return
            }
        }
        prefs.edit().putString(KEY_PENDING_TOGGLES, arr.toString()).apply()
    }

    fun consumePendingToggles(context: Context): String {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val raw = prefs.getString(KEY_PENDING_TOGGLES, "[]") ?: "[]"
        prefs.edit().putString(KEY_PENDING_TOGGLES, "[]").apply()
        return raw
    }

    fun refreshAllWidgets(context: Context) {
        val mgr = AppWidgetManager.getInstance(context)
        val providers = listOf(
            LarperTasksWidgetProvider::class.java,
            LarperCaptureWidgetProvider::class.java,
            LarperNoteWidgetProvider::class.java
        )
        for (cls in providers) {
            val cn = ComponentName(context, cls)
            val ids = mgr.getAppWidgetIds(cn)
            if (ids.isNotEmpty()) {
                when (cls) {
                    LarperTasksWidgetProvider::class.java -> LarperTasksWidgetProvider.updateWidgets(context, mgr, ids)
                    LarperCaptureWidgetProvider::class.java -> LarperCaptureWidgetProvider.updateWidgets(context, mgr, ids)
                    LarperNoteWidgetProvider::class.java -> LarperNoteWidgetProvider.updateWidgets(context, mgr, ids)
                }
            }
        }
    }

    fun isSystemDark(context: Context): Boolean {
        val uiMode = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
        return uiMode == Configuration.UI_MODE_NIGHT_YES
    }

    fun parseColorSafe(hex: String, fallback: String): Int {
        return try {
            Color.parseColor(hex)
        } catch (_: Exception) {
            Color.parseColor(fallback)
        }
    }

    fun toHex(color: Int): String {
        return String.format("#%06X", 0xFFFFFF and color)
    }

    fun resolveSystemPalette(context: Context, forceDark: Boolean? = null): ResolvedWidgetColors {
        val dark = forceDark ?: isSystemDark(context)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val surface = context.getColor(
                if (dark) android.R.color.system_neutral1_900 else android.R.color.system_neutral1_50
            )
            val card = context.getColor(
                if (dark) android.R.color.system_neutral1_800 else android.R.color.system_neutral1_0
            )
            val accent = context.getColor(
                if (dark) android.R.color.system_accent1_200 else android.R.color.system_accent1_600
            )
            val accentSoft = context.getColor(
                if (dark) android.R.color.system_accent1_700 else android.R.color.system_accent1_100
            )
            val onAccent = context.getColor(
                if (dark) android.R.color.system_accent1_900 else android.R.color.system_neutral1_0
            )
            val ink = context.getColor(
                if (dark) android.R.color.system_neutral1_50 else android.R.color.system_neutral1_900
            )
            val secondary = context.getColor(
                if (dark) android.R.color.system_neutral2_200 else android.R.color.system_neutral2_700
            )
            val border = context.getColor(
                if (dark) android.R.color.system_neutral2_700 else android.R.color.system_neutral2_200
            )
            return ResolvedWidgetColors(
                isDark = dark,
                surface = surface,
                card = card,
                accent = accent,
                accentSoft = accentSoft,
                onAccent = onAccent,
                ink = ink,
                secondary = secondary,
                border = border,
                surfaceHex = toHex(surface),
                cardHex = toHex(card),
                accentHex = toHex(accent),
                accentSoftHex = toHex(accentSoft),
                onAccentHex = toHex(onAccent),
                inkHex = toHex(ink),
                secondaryHex = toHex(secondary),
                borderHex = toHex(border)
            )
        }
        return presetColors("matcha", dark)
    }

    fun presetColors(presetId: String, dark: Boolean): ResolvedWidgetColors {
        val hexes = when (presetId) {
            "peach" -> if (dark) {
                arrayOf("#241C19", "#312622", "#F2A57C", "#422E26", "#2A160E", "#FAF0EA", "#CBB4A9", "#4A3730")
            } else {
                arrayOf("#FFF6F1", "#FFFFFF", "#D97745", "#FBE5D8", "#FFFFFF", "#2E1E18", "#7D6257", "#F1D4C5")
            }
            "lavender" -> if (dark) {
                arrayOf("#1E1C26", "#292634", "#B8A4F5", "#36304A", "#1C1630", "#F2EFFB", "#B8B1CF", "#413B56")
            } else {
                arrayOf("#F6F4FC", "#FFFFFF", "#7358C7", "#E9E3FA", "#FFFFFF", "#231E36", "#655E80", "#DCD5F4")
            }
            "sky" -> if (dark) {
                arrayOf("#182128", "#212D37", "#7AC2E8", "#283D4D", "#0F212D", "#EEF6FA", "#A5BCCB", "#324553")
            } else {
                arrayOf("#F2F8FC", "#FFFFFF", "#2E84B3", "#DCF0FA", "#FFFFFF", "#162632", "#546F82", "#CDE2EF")
            }
            "terracotta" -> if (dark) {
                arrayOf("#211B19", "#2C2421", "#E08256", "#3E2920", "#FFFFFF", "#F4ECE8", "#B8ABA4", "#443631")
            } else {
                arrayOf("#FAF3EE", "#FFFFFF", "#C65D31", "#F7E0D5", "#FFFFFF", "#2B1E19", "#745F56", "#E9D2C7")
            }
            "charcoal" -> if (dark) {
                arrayOf("#1C1E20", "#25282B", "#5EA398", "#1D2F2D", "#FFFFFF", "#ECEAE4", "#A2A09A", "#303438")
            } else {
                arrayOf("#F5F4F0", "#FFFFFD", "#3D7C72", "#E4F0ED", "#FFFFFF", "#1C1E20", "#525558", "#DAD6CE")
            }
            else -> if (dark) {
                arrayOf("#1B2320", "#24302B", "#7BC4A4", "#2A3E35", "#102119", "#EEF5F0", "#A5BCB0", "#34473E")
            } else {
                arrayOf("#F2F8F3", "#FFFFFF", "#3F8E6E", "#DCF0E4", "#FFFFFF", "#1B2B23", "#547264", "#CDE3D6")
            }
        }
        return ResolvedWidgetColors(
            isDark = dark,
            surface = Color.parseColor(hexes[0]),
            card = Color.parseColor(hexes[1]),
            accent = Color.parseColor(hexes[2]),
            accentSoft = Color.parseColor(hexes[3]),
            onAccent = Color.parseColor(hexes[4]),
            ink = Color.parseColor(hexes[5]),
            secondary = Color.parseColor(hexes[6]),
            border = Color.parseColor(hexes[7]),
            surfaceHex = hexes[0],
            cardHex = hexes[1],
            accentHex = hexes[2],
            accentSoftHex = hexes[3],
            onAccentHex = hexes[4],
            inkHex = hexes[5],
            secondaryHex = hexes[6],
            borderHex = hexes[7]
        )
    }

    fun resolveWidgetColors(context: Context, kind: String, snap: JSONObject?): ResolvedWidgetColors {
        val appTheme = snap?.optString("appTheme", "")
        val dark = when (appTheme) {
            "dark" -> true
            "light" -> false
            else -> isSystemDark(context)
        }
        val cfg = snap?.optJSONObject("configs")?.optJSONObject(kind)
        val colorMode = cfg?.optString("colorMode", "system") ?: "system"
        val presetId = cfg?.optString("presetId", "matcha") ?: "matcha"
        val customAccent = cfg?.optString("customAccent", "#7BC4A4") ?: "#7BC4A4"

        return when (colorMode) {
            "system" -> resolveSystemPalette(context, isSystemDark(context))
            "app" -> presetColors("charcoal", dark)
            "custom" -> {
                val base = presetColors("charcoal", dark)
                val accent = parseColorSafe(customAccent, base.accentHex)
                val accentSoft = Color.argb(
                    48,
                    Color.red(accent),
                    Color.green(accent),
                    Color.blue(accent)
                )
                base.copy(
                    accent = accent,
                    accentSoft = accentSoft,
                    accentHex = toHex(accent),
                    accentSoftHex = toHex(accentSoft)
                )
            }
            else -> presetColors(presetId, dark)
        }
    }

    fun mascotEmoji(id: String): String = when (id) {
        "sprout" -> "🌱"
        "kitty" -> "🐱"
        "sparkles" -> "✨"
        "notebook" -> "📓"
        "cloud" -> "☁️"
        else -> ""
    }

    fun cornerDp(style: String): Float = when (style) {
        "crisp" -> 12f
        "soft" -> 20f
        else -> 28f
    }

    fun createRoundedCardBitmap(
        context: Context,
        widthDp: Int,
        heightDp: Int,
        radiusDp: Float,
        fillColor: Int,
        borderColor: Int,
        opacityPercent: Int
    ): Bitmap {
        val density = context.resources.displayMetrics.density
        val w = (widthDp * density).roundToInt().coerceAtLeast(120)
        val h = (heightDp * density).roundToInt().coerceAtLeast(100)
        val radiusPx = radiusDp * density
        val strokePx = 1.2f * density

        val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val rect = RectF(strokePx / 2f, strokePx / 2f, w - strokePx / 2f, h - strokePx / 2f)

        val alpha = ((opacityPercent.coerceIn(75, 100) / 100f) * 255f).roundToInt()
        val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = Color.argb(alpha, Color.red(fillColor), Color.green(fillColor), Color.blue(fillColor))
        }
        canvas.drawRoundRect(rect, radiusPx, radiusPx, fillPaint)

        val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = strokePx
            color = borderColor
        }
        canvas.drawRoundRect(rect, radiusPx, radiusPx, borderPaint)
        return bitmap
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
import android.net.Uri
import android.view.View
import android.widget.RemoteViews
import ${packageName}.R

class LarperTasksWidgetProvider : AppWidgetProvider() {
    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        updateWidgets(context, appWidgetManager, appWidgetIds)
    }

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        if (intent.action == ACTION_TOGGLE_TASK) {
            val localId = intent.getStringExtra(EXTRA_LOCAL_ID) ?: return
            LarperWidgetPrefs.recordPendingToggle(context, localId)
            LarperWidgetPrefs.refreshAllWidgets(context)
        }
    }

    companion object {
        const val ACTION_TOGGLE_TASK = "${packageName}.ACTION_TOGGLE_TASK"
        const val EXTRA_LOCAL_ID = "local_id"

        private val ROW_IDS = intArrayOf(
            R.id.task_row_0,
            R.id.task_row_1,
            R.id.task_row_2,
            R.id.task_row_3,
            R.id.task_row_4
        )
        private val ROW_BG_IDS = intArrayOf(
            R.id.task_row_bg_0,
            R.id.task_row_bg_1,
            R.id.task_row_bg_2,
            R.id.task_row_bg_3,
            R.id.task_row_bg_4
        )
        private val CHECK_IDS = intArrayOf(
            R.id.task_check_0,
            R.id.task_check_1,
            R.id.task_check_2,
            R.id.task_check_3,
            R.id.task_check_4
        )
        private val CONTENT_IDS = intArrayOf(
            R.id.task_content_0,
            R.id.task_content_1,
            R.id.task_content_2,
            R.id.task_content_3,
            R.id.task_content_4
        )
        private val TITLE_IDS = intArrayOf(
            R.id.task_title_0,
            R.id.task_title_1,
            R.id.task_title_2,
            R.id.task_title_3,
            R.id.task_title_4
        )
        private val DUE_IDS = intArrayOf(
            R.id.task_due_0,
            R.id.task_due_1,
            R.id.task_due_2,
            R.id.task_due_3,
            R.id.task_due_4
        )

        fun updateWidgets(context: Context, mgr: AppWidgetManager, appWidgetIds: IntArray) {
            val snap = LarperWidgetPrefs.getSnapshot(context)
            val cfg = snap?.optJSONObject("configs")?.optJSONObject("tasks")
            val colors = LarperWidgetPrefs.resolveWidgetColors(context, "tasks", snap)

            val title = cfg?.optString("title", "Today's Sprouts") ?: "Today's Sprouts"
            val mascotId = cfg?.optString("mascot", "sprout") ?: "sprout"
            val emoji = LarperWidgetPrefs.mascotEmoji(mascotId)
            val cornerStyle = cfg?.optString("cornerStyle", "bubbly") ?: "bubbly"
            val opacity = cfg?.optInt("opacityPercent", 96) ?: 96
            val tapToToggle = cfg?.optBoolean("tapToToggle", true) ?: true

            val stats = snap?.optJSONObject("stats")
            val activeCount = stats?.optInt("activeCount", 0) ?: 0
            val tasks = snap?.optJSONArray("tasks")

            val bgBitmap = LarperWidgetPrefs.createRoundedCardBitmap(
                context = context,
                widthDp = 320,
                heightDp = 220,
                radiusDp = LarperWidgetPrefs.cornerDp(cornerStyle),
                fillColor = colors.surface,
                borderColor = colors.border,
                opacityPercent = opacity
            )

            for (appWidgetId in appWidgetIds) {
                val views = RemoteViews(context.packageName, R.layout.larper_tasks_widget)
                views.setImageViewBitmap(R.id.widget_bg_image, bgBitmap)

                val headerText = if (emoji.isNotEmpty()) "$emoji $title" else title
                views.setTextViewText(R.id.widget_title, headerText)
                views.setTextColor(R.id.widget_title, colors.ink)

                views.setTextViewText(R.id.widget_badge, "$activeCount left")
                views.setTextColor(R.id.widget_badge, colors.accent)
                views.setInt(R.id.widget_badge_bg, "setColorFilter", colors.accentSoft)

                views.setInt(R.id.widget_calendar_bg, "setColorFilter", colors.accentSoft)
                views.setTextColor(R.id.widget_calendar_label, colors.accent)
                views.setInt(R.id.widget_add_bg, "setColorFilter", colors.accent)
                views.setTextColor(R.id.widget_add_label, colors.onAccent)

                val openTasksIntent = Intent(Intent.ACTION_VIEW, Uri.parse("larper://tasks")).apply {
                    setPackage(context.packageName)
                }
                val openTasksPi = PendingIntent.getActivity(
                    context,
                    901,
                    openTasksIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
                views.setOnClickPendingIntent(R.id.widget_title, openTasksPi)
                views.setOnClickPendingIntent(R.id.widget_badge_container, openTasksPi)

                val openCalendarIntent = Intent(
                    Intent.ACTION_VIEW,
                    Uri.parse("larper://tasks?view=calendar")
                ).apply { setPackage(context.packageName) }
                val openCalendarPi = PendingIntent.getActivity(
                    context,
                    902,
                    openCalendarIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
                views.setOnClickPendingIntent(R.id.widget_calendar_btn, openCalendarPi)

                val addTaskIntent = Intent(
                    Intent.ACTION_VIEW,
                    Uri.parse("larper://capture?mode=task")
                ).apply { setPackage(context.packageName) }
                val addTaskPi = PendingIntent.getActivity(
                    context,
                    903,
                    addTaskIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
                views.setOnClickPendingIntent(R.id.widget_add_btn, addTaskPi)

                val count = tasks?.length() ?: 0
                if (count == 0) {
                    views.setViewVisibility(R.id.widget_empty_text, View.VISIBLE)
                    views.setTextColor(R.id.widget_empty_text, colors.secondary)
                    views.setOnClickPendingIntent(R.id.widget_empty_text, addTaskPi)
                } else {
                    views.setViewVisibility(R.id.widget_empty_text, View.GONE)
                }

                for (i in ROW_IDS.indices) {
                    if (i < count && tasks != null) {
                        val item = tasks.optJSONObject(i)
                        if (item == null) {
                            views.setViewVisibility(ROW_IDS[i], View.GONE)
                            continue
                        }
                        val localId = item.optString("local_id", "")
                        val taskTitle = item.optString("title", "Task")
                        val isDone = item.optBoolean("is_done", false)
                        val isOverdue = item.optBoolean("is_overdue", false)
                        val dueLabel = if (item.isNull("due_label")) "" else item.optString("due_label", "")

                        views.setViewVisibility(ROW_IDS[i], View.VISIBLE)
                        views.setInt(ROW_BG_IDS[i], "setColorFilter", colors.card)

                        views.setTextViewText(CHECK_IDS[i], if (isDone) "✓" else "○")
                        views.setTextColor(CHECK_IDS[i], if (isDone) colors.accent else colors.secondary)

                        views.setTextViewText(TITLE_IDS[i], taskTitle)
                        views.setTextColor(TITLE_IDS[i], if (isDone) colors.secondary else colors.ink)

                        if (dueLabel.isNotEmpty()) {
                            views.setViewVisibility(DUE_IDS[i], View.VISIBLE)
                            views.setTextViewText(DUE_IDS[i], dueLabel)
                            views.setTextColor(DUE_IDS[i], if (isOverdue) colors.accent else colors.secondary)
                        } else {
                            views.setViewVisibility(DUE_IDS[i], View.GONE)
                        }

                        if (localId.isNotEmpty()) {
                            val taskOpenIntent = Intent(
                                Intent.ACTION_VIEW,
                                Uri.parse("larper://task/\${Uri.encode(localId)}")
                            ).apply { setPackage(context.packageName) }
                            val openPi = PendingIntent.getActivity(
                                context,
                                2000 + i + (appWidgetId * 10),
                                taskOpenIntent,
                                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                            )
                            // Tapping the task title / due date always opens the Task Editor & Calendar
                            views.setOnClickPendingIntent(CONTENT_IDS[i], openPi)

                            if (tapToToggle) {
                                val toggleIntent = Intent(context, LarperTasksWidgetProvider::class.java).apply {
                                    action = ACTION_TOGGLE_TASK
                                    putExtra(EXTRA_LOCAL_ID, localId)
                                }
                                val togglePi = PendingIntent.getBroadcast(
                                    context,
                                    1000 + i + (appWidgetId * 10),
                                    toggleIntent,
                                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                                )
                                views.setOnClickPendingIntent(CHECK_IDS[i], togglePi)
                            } else {
                                views.setOnClickPendingIntent(CHECK_IDS[i], openPi)
                                views.setOnClickPendingIntent(ROW_IDS[i], openPi)
                            }
                        }
                    } else {
                        views.setViewVisibility(ROW_IDS[i], View.GONE)
                    }
                }

                mgr.updateAppWidget(appWidgetId, views)
            }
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
import android.view.View
import android.widget.RemoteViews
import ${packageName}.R

class LarperCaptureWidgetProvider : AppWidgetProvider() {
    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        updateWidgets(context, appWidgetManager, appWidgetIds)
    }

    companion object {
        fun updateWidgets(context: Context, mgr: AppWidgetManager, appWidgetIds: IntArray) {
            val snap = LarperWidgetPrefs.getSnapshot(context)
            val cfg = snap?.optJSONObject("configs")?.optJSONObject("capture")
            val colors = LarperWidgetPrefs.resolveWidgetColors(context, "capture", snap)

            val title = cfg?.optString("title", "Quick Thought") ?: "Quick Thought"
            val mascotId = cfg?.optString("mascot", "sparkles") ?: "sparkles"
            val emoji = LarperWidgetPrefs.mascotEmoji(mascotId)
            val cornerStyle = cfg?.optString("cornerStyle", "bubbly") ?: "bubbly"
            val opacity = cfg?.optInt("opacityPercent", 96) ?: 96
            val promptText = cfg?.optString("promptText", "Drop a note or task before it slips...")
                ?: "Drop a note or task before it slips..."
            val showNote = cfg?.optBoolean("showNoteButton", true) ?: true
            val showTask = cfg?.optBoolean("showTaskButton", true) ?: true
            val showAsk = cfg?.optBoolean("showAskButton", true) ?: true

            val overdueCount = snap?.optJSONObject("stats")?.optInt("overdueCount", 0) ?: 0

            val bgBitmap = LarperWidgetPrefs.createRoundedCardBitmap(
                context = context,
                widthDp = 320,
                heightDp = 150,
                radiusDp = LarperWidgetPrefs.cornerDp(cornerStyle),
                fillColor = colors.surface,
                borderColor = colors.border,
                opacityPercent = opacity
            )

            for (appWidgetId in appWidgetIds) {
                val views = RemoteViews(context.packageName, R.layout.larper_capture_widget)
                views.setImageViewBitmap(R.id.widget_bg_image, bgBitmap)

                val headerText = if (emoji.isNotEmpty()) "$emoji $title" else title
                views.setTextViewText(R.id.widget_title, headerText)
                views.setTextColor(R.id.widget_title, colors.ink)

                views.setTextViewText(R.id.widget_badge, "$overdueCount overdue")
                views.setTextColor(R.id.widget_badge, colors.accent)
                views.setInt(R.id.widget_badge_bg, "setColorFilter", colors.accentSoft)

                views.setTextViewText(R.id.capture_prompt_text, promptText)
                views.setTextColor(R.id.capture_prompt_text, colors.secondary)
                views.setInt(R.id.capture_prompt_bg, "setColorFilter", colors.card)

                views.setViewVisibility(R.id.btn_note, if (showNote) View.VISIBLE else View.GONE)
                views.setInt(R.id.btn_note_bg, "setColorFilter", colors.accent)
                views.setTextColor(R.id.btn_note_text, colors.onAccent)

                views.setViewVisibility(R.id.btn_task, if (showTask) View.VISIBLE else View.GONE)
                views.setInt(R.id.btn_task_bg, "setColorFilter", colors.accentSoft)
                views.setTextColor(R.id.btn_task_text, colors.accent)

                views.setViewVisibility(R.id.btn_ask, if (showAsk) View.VISIBLE else View.GONE)
                views.setInt(R.id.btn_ask_bg, "setColorFilter", colors.card)
                views.setTextColor(R.id.btn_ask_text, colors.ink)

                fun linkIntent(uriStr: String, reqCode: Int): PendingIntent {
                    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(uriStr)).apply {
                        setPackage(context.packageName)
                    }
                    return PendingIntent.getActivity(
                        context,
                        reqCode,
                        intent,
                        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                    )
                }

                views.setOnClickPendingIntent(R.id.capture_prompt_box, linkIntent("larper://capture?mode=note", 3001))
                views.setOnClickPendingIntent(R.id.btn_note, linkIntent("larper://capture?mode=note", 3002))
                views.setOnClickPendingIntent(R.id.btn_task, linkIntent("larper://capture?mode=task", 3003))
                views.setOnClickPendingIntent(R.id.btn_ask, linkIntent("larper://ask", 3004))

                mgr.updateAppWidget(appWidgetId, views)
            }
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
import android.view.View
import android.widget.RemoteViews
import ${packageName}.R

class LarperNoteWidgetProvider : AppWidgetProvider() {
    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        updateWidgets(context, appWidgetManager, appWidgetIds)
    }

    companion object {
        fun updateWidgets(context: Context, mgr: AppWidgetManager, appWidgetIds: IntArray) {
            val snap = LarperWidgetPrefs.getSnapshot(context)
            val cfg = snap?.optJSONObject("configs")?.optJSONObject("note")
            val colors = LarperWidgetPrefs.resolveWidgetColors(context, "note", snap)

            val title = cfg?.optString("title", "Pocket Note") ?: "Pocket Note"
            val mascotId = cfg?.optString("mascot", "notebook") ?: "notebook"
            val emoji = LarperWidgetPrefs.mascotEmoji(mascotId)
            val cornerStyle = cfg?.optString("cornerStyle", "soft") ?: "soft"
            val opacity = cfg?.optInt("opacityPercent", 96) ?: 96
            val showTags = cfg?.optBoolean("showTags", true) ?: true

            val note = snap?.optJSONObject("pinnedNote")
            val noteId = note?.optString("local_id", "") ?: ""
            val noteTitle = note?.optString("title", "No note cached yet") ?: "No note cached yet"
            val noteExcerpt = note?.optString(
                "excerpt",
                "Sync with your laptop or capture a note to pin it here."
            ) ?: "Sync with your laptop or capture a note to pin it here."
            val updatedLabel = note?.optString("updatedLabel", "Ready") ?: "Ready"
            val tagsArr = note?.optJSONArray("tags")
            val tagText = buildString {
                if (tagsArr != null) {
                    for (i in 0 until minOf(3, tagsArr.length())) {
                        if (i > 0) append("  ")
                        append("#").append(tagsArr.optString(i))
                    }
                }
            }

            val bgBitmap = LarperWidgetPrefs.createRoundedCardBitmap(
                context = context,
                widthDp = 320,
                heightDp = 170,
                radiusDp = LarperWidgetPrefs.cornerDp(cornerStyle),
                fillColor = colors.surface,
                borderColor = colors.border,
                opacityPercent = opacity
            )

            for (appWidgetId in appWidgetIds) {
                val views = RemoteViews(context.packageName, R.layout.larper_note_widget)
                views.setImageViewBitmap(R.id.widget_bg_image, bgBitmap)

                val headerText = if (emoji.isNotEmpty()) "$emoji $title" else title
                views.setTextViewText(R.id.widget_title, headerText)
                views.setTextColor(R.id.widget_title, colors.ink)

                views.setTextViewText(R.id.widget_badge, updatedLabel)
                views.setTextColor(R.id.widget_badge, colors.accent)
                views.setInt(R.id.widget_badge_bg, "setColorFilter", colors.accentSoft)

                views.setInt(R.id.note_card_bg, "setColorFilter", colors.card)
                views.setTextViewText(R.id.note_title, noteTitle)
                views.setTextColor(R.id.note_title, colors.ink)
                views.setTextViewText(R.id.note_excerpt, noteExcerpt)
                views.setTextColor(R.id.note_excerpt, colors.secondary)

                if (showTags && tagText.isNotEmpty()) {
                    views.setViewVisibility(R.id.note_tags, View.VISIBLE)
                    views.setTextViewText(R.id.note_tags, tagText)
                    views.setTextColor(R.id.note_tags, colors.accent)
                } else {
                    views.setViewVisibility(R.id.note_tags, View.GONE)
                }

                val targetUri = if (noteId.isNotEmpty()) {
                    "larper://note/\${Uri.encode(noteId)}"
                } else {
                    "larper://notes"
                }
                val openIntent = Intent(Intent.ACTION_VIEW, Uri.parse(targetUri)).apply {
                    setPackage(context.packageName)
                }
                val openPi = PendingIntent.getActivity(
                    context,
                    4001 + appWidgetId,
                    openIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
                views.setOnClickPendingIntent(R.id.widget_root, openPi)

                mgr.updateAppWidget(appWidgetId, views)
            }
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

class LarperWidgetModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "LarperWidgetModule"

    @ReactMethod
    fun syncWidgetSnapshot(snapshotJson: String, promise: Promise) {
        try {
            LarperWidgetPrefs.saveSnapshot(reactContext, snapshotJson)
            LarperWidgetPrefs.refreshAllWidgets(reactContext)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("WIDGET_SYNC_ERROR", e)
        }
    }

    @ReactMethod
    fun consumePendingToggles(promise: Promise) {
        try {
            promise.resolve(LarperWidgetPrefs.consumePendingToggles(reactContext))
        } catch (e: Exception) {
            promise.reject("WIDGET_TOGGLE_ERROR", e)
        }
    }

    @ReactMethod
    fun getSystemDynamicPalette(promise: Promise) {
        try {
            val colors = LarperWidgetPrefs.resolveSystemPalette(reactContext)
            val map = Arguments.createMap().apply {
                putBoolean("isDark", colors.isDark)
                putString("surface", colors.surfaceHex)
                putString("card", colors.cardHex)
                putString("accent", colors.accentHex)
                putString("accentSoft", colors.accentSoftHex)
                putString("onAccent", colors.onAccentHex)
                putString("ink", colors.inkHex)
                putString("secondary", colors.secondaryHex)
                putString("border", colors.borderHex)
            }
            promise.resolve(map)
        } catch (e: Exception) {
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
            val mgr = AppWidgetManager.getInstance(reactContext)
            if (!mgr.isRequestPinAppWidgetSupported) {
                promise.resolve(false)
                return
            }
            val cls = when (kind) {
                "capture" -> LarperCaptureWidgetProvider::class.java
                "note" -> LarperNoteWidgetProvider::class.java
                else -> LarperTasksWidgetProvider::class.java
            }
            val provider = ComponentName(reactContext, cls)
            val ok = mgr.requestPinAppWidget(provider, null, null)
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

const ROUNDED_BOX_XML = `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android"
    android:shape="rectangle">
    <solid android:color="#FFFFFFFF" />
    <corners android:radius="14dp" />
</shape>
`;

const PILL_BOX_XML = `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android"
    android:shape="rectangle">
    <solid android:color="#FFFFFFFF" />
    <corners android:radius="999dp" />
</shape>
`;

const TASKS_INFO_XML = `<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
    android:initialLayout="@layout/larper_tasks_widget"
    android:minWidth="250dp"
    android:minHeight="130dp"
    android:targetCellWidth="4"
    android:targetCellHeight="3"
    android:resizeMode="horizontal|vertical"
    android:updatePeriodMillis="1800000"
    android:widgetCategory="home_screen" />
`;

const CAPTURE_INFO_XML = `<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
    android:initialLayout="@layout/larper_capture_widget"
    android:minWidth="250dp"
    android:minHeight="110dp"
    android:targetCellWidth="4"
    android:targetCellHeight="2"
    android:resizeMode="horizontal|vertical"
    android:updatePeriodMillis="3600000"
    android:widgetCategory="home_screen" />
`;

const NOTE_INFO_XML = `<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
    android:initialLayout="@layout/larper_note_widget"
    android:minWidth="250dp"
    android:minHeight="110dp"
    android:targetCellWidth="4"
    android:targetCellHeight="2"
    android:resizeMode="horizontal|vertical"
    android:updatePeriodMillis="1800000"
    android:widgetCategory="home_screen" />
`;

function taskRowLayout(idx) {
  return `
            <FrameLayout
                android:id="@+id/task_row_${idx}"
                android:layout_width="match_parent"
                android:layout_height="wrap_content"
                android:layout_marginBottom="6dp"
                android:visibility="gone">
                <ImageView
                    android:id="@+id/task_row_bg_${idx}"
                    android:layout_width="match_parent"
                    android:layout_height="match_parent"
                    android:src="@drawable/larper_rounded_box"
                    android:scaleType="fitXY" />
                <LinearLayout
                    android:layout_width="match_parent"
                    android:layout_height="wrap_content"
                    android:orientation="horizontal"
                    android:gravity="center_vertical"
                    android:paddingStart="6dp"
                    android:paddingEnd="10dp"
                    android:paddingTop="4dp"
                    android:paddingBottom="4dp">
                    <TextView
                        android:id="@+id/task_check_${idx}"
                        android:layout_width="30dp"
                        android:layout_height="30dp"
                        android:gravity="center"
                        android:text="○"
                        android:textSize="15sp"
                        android:textStyle="bold" />
                    <LinearLayout
                        android:id="@+id/task_content_${idx}"
                        android:layout_width="0dp"
                        android:layout_height="wrap_content"
                        android:layout_weight="1"
                        android:orientation="horizontal"
                        android:gravity="center_vertical"
                        android:paddingStart="4dp"
                        android:paddingTop="4dp"
                        android:paddingBottom="4dp">
                        <TextView
                            android:id="@+id/task_title_${idx}"
                            android:layout_width="0dp"
                            android:layout_height="wrap_content"
                            android:layout_weight="1"
                            android:ellipsize="end"
                            android:maxLines="1"
                            android:textSize="13sp"
                            android:textStyle="bold" />
                        <TextView
                            android:id="@+id/task_due_${idx}"
                            android:layout_width="wrap_content"
                            android:layout_height="wrap_content"
                            android:layout_marginStart="8dp"
                            android:textSize="11sp"
                            android:textStyle="bold" />
                    </LinearLayout>
                </LinearLayout>
            </FrameLayout>`;
}

const TASKS_LAYOUT_XML = `<?xml version="1.0" encoding="utf-8"?>
<FrameLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:id="@+id/widget_root"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:padding="4dp">

    <ImageView
        android:id="@+id/widget_bg_image"
        android:layout_width="match_parent"
        android:layout_height="match_parent"
        android:scaleType="fitXY" />

    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="match_parent"
        android:orientation="vertical"
        android:padding="14dp">

        <LinearLayout
            android:id="@+id/widget_header_row"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:orientation="horizontal"
            android:gravity="center_vertical"
            android:layout_marginBottom="10dp">

            <TextView
                android:id="@+id/widget_title"
                android:layout_width="0dp"
                android:layout_height="wrap_content"
                android:layout_weight="1"
                android:ellipsize="end"
                android:maxLines="1"
                android:text="🌱 Today's Sprouts"
                android:textSize="15sp"
                android:textStyle="bold" />

            <FrameLayout
                android:id="@+id/widget_calendar_btn"
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:layout_marginEnd="6dp">
                <ImageView
                    android:id="@+id/widget_calendar_bg"
                    android:layout_width="match_parent"
                    android:layout_height="match_parent"
                    android:src="@drawable/larper_pill_box"
                    android:scaleType="fitXY" />
                <TextView
                    android:id="@+id/widget_calendar_label"
                    android:layout_width="wrap_content"
                    android:layout_height="wrap_content"
                    android:paddingStart="8dp"
                    android:paddingEnd="8dp"
                    android:paddingTop="3dp"
                    android:paddingBottom="3dp"
                    android:text="📅"
                    android:textSize="11sp"
                    android:textStyle="bold" />
            </FrameLayout>

            <FrameLayout
                android:id="@+id/widget_add_btn"
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:layout_marginEnd="6dp">
                <ImageView
                    android:id="@+id/widget_add_bg"
                    android:layout_width="match_parent"
                    android:layout_height="match_parent"
                    android:src="@drawable/larper_pill_box"
                    android:scaleType="fitXY" />
                <TextView
                    android:id="@+id/widget_add_label"
                    android:layout_width="wrap_content"
                    android:layout_height="wrap_content"
                    android:paddingStart="9dp"
                    android:paddingEnd="9dp"
                    android:paddingTop="2dp"
                    android:paddingBottom="2dp"
                    android:text="+"
                    android:textSize="13sp"
                    android:textStyle="bold" />
            </FrameLayout>

            <FrameLayout
                android:id="@+id/widget_badge_container"
                android:layout_width="wrap_content"
                android:layout_height="wrap_content">
                <ImageView
                    android:id="@+id/widget_badge_bg"
                    android:layout_width="match_parent"
                    android:layout_height="match_parent"
                    android:src="@drawable/larper_pill_box"
                    android:scaleType="fitXY" />
                <TextView
                    android:id="@+id/widget_badge"
                    android:layout_width="wrap_content"
                    android:layout_height="wrap_content"
                    android:paddingStart="10dp"
                    android:paddingEnd="10dp"
                    android:paddingTop="3dp"
                    android:paddingBottom="3dp"
                    android:text="0 left"
                    android:textSize="11sp"
                    android:textStyle="bold" />
            </FrameLayout>
        </LinearLayout>

        <TextView
            android:id="@+id/widget_empty_text"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:gravity="center"
            android:padding="14dp"
            android:text="All caught up! Tap + to add a task."
            android:textSize="12sp"
            android:visibility="gone" />

        <LinearLayout
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:orientation="vertical">
            ${[0, 1, 2, 3, 4].map(taskRowLayout).join("\n")}
        </LinearLayout>
    </LinearLayout>
</FrameLayout>
`;

const CAPTURE_LAYOUT_XML = `<?xml version="1.0" encoding="utf-8"?>
<FrameLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:id="@+id/widget_root"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:padding="4dp">

    <ImageView
        android:id="@+id/widget_bg_image"
        android:layout_width="match_parent"
        android:layout_height="match_parent"
        android:scaleType="fitXY" />

    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="match_parent"
        android:orientation="vertical"
        android:padding="14dp">

        <LinearLayout
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:orientation="horizontal"
            android:gravity="center_vertical"
            android:layout_marginBottom="8dp">

            <TextView
                android:id="@+id/widget_title"
                android:layout_width="0dp"
                android:layout_height="wrap_content"
                android:layout_weight="1"
                android:ellipsize="end"
                android:maxLines="1"
                android:text="✨ Quick Thought"
                android:textSize="15sp"
                android:textStyle="bold" />

            <FrameLayout
                android:layout_width="wrap_content"
                android:layout_height="wrap_content">
                <ImageView
                    android:id="@+id/widget_badge_bg"
                    android:layout_width="match_parent"
                    android:layout_height="match_parent"
                    android:src="@drawable/larper_pill_box"
                    android:scaleType="fitXY" />
                <TextView
                    android:id="@+id/widget_badge"
                    android:layout_width="wrap_content"
                    android:layout_height="wrap_content"
                    android:paddingStart="10dp"
                    android:paddingEnd="10dp"
                    android:paddingTop="3dp"
                    android:paddingBottom="3dp"
                    android:text="0 overdue"
                    android:textSize="11sp"
                    android:textStyle="bold" />
            </FrameLayout>
        </LinearLayout>

        <FrameLayout
            android:id="@+id/capture_prompt_box"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:layout_marginBottom="10dp">
            <ImageView
                android:id="@+id/capture_prompt_bg"
                android:layout_width="match_parent"
                android:layout_height="match_parent"
                android:src="@drawable/larper_rounded_box"
                android:scaleType="fitXY" />
            <TextView
                android:id="@+id/capture_prompt_text"
                android:layout_width="match_parent"
                android:layout_height="wrap_content"
                android:ellipsize="end"
                android:maxLines="1"
                android:paddingStart="12dp"
                android:paddingEnd="12dp"
                android:paddingTop="8dp"
                android:paddingBottom="8dp"
                android:text="Drop a note or task before it slips..."
                android:textSize="12sp" />
        </FrameLayout>

        <LinearLayout
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:orientation="horizontal">

            <FrameLayout
                android:id="@+id/btn_note"
                android:layout_width="0dp"
                android:layout_height="36dp"
                android:layout_weight="1"
                android:layout_marginEnd="6dp">
                <ImageView
                    android:id="@+id/btn_note_bg"
                    android:layout_width="match_parent"
                    android:layout_height="match_parent"
                    android:src="@drawable/larper_rounded_box"
                    android:scaleType="fitXY" />
                <TextView
                    android:id="@+id/btn_note_text"
                    android:layout_width="match_parent"
                    android:layout_height="match_parent"
                    android:gravity="center"
                    android:text="+ Note"
                    android:textSize="12sp"
                    android:textStyle="bold" />
            </FrameLayout>

            <FrameLayout
                android:id="@+id/btn_task"
                android:layout_width="0dp"
                android:layout_height="36dp"
                android:layout_weight="1"
                android:layout_marginEnd="6dp">
                <ImageView
                    android:id="@+id/btn_task_bg"
                    android:layout_width="match_parent"
                    android:layout_height="match_parent"
                    android:src="@drawable/larper_rounded_box"
                    android:scaleType="fitXY" />
                <TextView
                    android:id="@+id/btn_task_text"
                    android:layout_width="match_parent"
                    android:layout_height="match_parent"
                    android:gravity="center"
                    android:text="✓ Task"
                    android:textSize="12sp"
                    android:textStyle="bold" />
            </FrameLayout>

            <FrameLayout
                android:id="@+id/btn_ask"
                android:layout_width="0dp"
                android:layout_height="36dp"
                android:layout_weight="1">
                <ImageView
                    android:id="@+id/btn_ask_bg"
                    android:layout_width="match_parent"
                    android:layout_height="match_parent"
                    android:src="@drawable/larper_rounded_box"
                    android:scaleType="fitXY" />
                <TextView
                    android:id="@+id/btn_ask_text"
                    android:layout_width="match_parent"
                    android:layout_height="match_parent"
                    android:gravity="center"
                    android:text="✦ Ask"
                    android:textSize="12sp"
                    android:textStyle="bold" />
            </FrameLayout>
        </LinearLayout>
    </LinearLayout>
</FrameLayout>
`;

const NOTE_LAYOUT_XML = `<?xml version="1.0" encoding="utf-8"?>
<FrameLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:id="@+id/widget_root"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:padding="4dp">

    <ImageView
        android:id="@+id/widget_bg_image"
        android:layout_width="match_parent"
        android:layout_height="match_parent"
        android:scaleType="fitXY" />

    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="match_parent"
        android:orientation="vertical"
        android:padding="14dp">

        <LinearLayout
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:orientation="horizontal"
            android:gravity="center_vertical"
            android:layout_marginBottom="8dp">

            <TextView
                android:id="@+id/widget_title"
                android:layout_width="0dp"
                android:layout_height="wrap_content"
                android:layout_weight="1"
                android:ellipsize="end"
                android:maxLines="1"
                android:text="📓 Pocket Note"
                android:textSize="15sp"
                android:textStyle="bold" />

            <FrameLayout
                android:layout_width="wrap_content"
                android:layout_height="wrap_content">
                <ImageView
                    android:id="@+id/widget_badge_bg"
                    android:layout_width="match_parent"
                    android:layout_height="match_parent"
                    android:src="@drawable/larper_pill_box"
                    android:scaleType="fitXY" />
                <TextView
                    android:id="@+id/widget_badge"
                    android:layout_width="wrap_content"
                    android:layout_height="wrap_content"
                    android:paddingStart="10dp"
                    android:paddingEnd="10dp"
                    android:paddingTop="3dp"
                    android:paddingBottom="3dp"
                    android:text="Ready"
                    android:textSize="11sp"
                    android:textStyle="bold" />
            </FrameLayout>
        </LinearLayout>

        <FrameLayout
            android:layout_width="match_parent"
            android:layout_height="match_parent">
            <ImageView
                android:id="@+id/note_card_bg"
                android:layout_width="match_parent"
                android:layout_height="match_parent"
                android:src="@drawable/larper_rounded_box"
                android:scaleType="fitXY" />
            <LinearLayout
                android:layout_width="match_parent"
                android:layout_height="match_parent"
                android:orientation="vertical"
                android:padding="12dp">
                <TextView
                    android:id="@+id/note_title"
                    android:layout_width="match_parent"
                    android:layout_height="wrap_content"
                    android:ellipsize="end"
                    android:maxLines="1"
                    android:textSize="14sp"
                    android:textStyle="bold" />
                <TextView
                    android:id="@+id/note_excerpt"
                    android:layout_width="match_parent"
                    android:layout_height="wrap_content"
                    android:layout_marginTop="4dp"
                    android:ellipsize="end"
                    android:maxLines="3"
                    android:textSize="12sp" />
                <TextView
                    android:id="@+id/note_tags"
                    android:layout_width="match_parent"
                    android:layout_height="wrap_content"
                    android:layout_marginTop="6dp"
                    android:ellipsize="end"
                    android:maxLines="1"
                    android:textSize="11sp"
                    android:textStyle="bold" />
            </LinearLayout>
        </FrameLayout>
    </LinearLayout>
</FrameLayout>
`;

const withLarperWidgets = (config) => {
  config = withAndroidManifest(config, (cfg) => {
    const application = cfg.modResults.manifest.application?.[0];
    if (application) {
      addReceiverIfMissing(
        application,
        ".widgets.LarperTasksWidgetProvider",
        "LARPer • Today's Sprouts",
        "@xml/larper_tasks_widget_info",
        [`${cfg.android?.package || "com.larper.mobile"}.ACTION_TOGGLE_TASK`]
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
        "LARPer • Pocket Note",
        "@xml/larper_note_widget_info"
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
      writeFile(path.join(javaDir, "LarperWidgetModule.kt"), larperWidgetModuleKt(pkg));
      writeFile(path.join(javaDir, "LarperWidgetPackage.kt"), larperWidgetPackageKt(pkg));

      const resDir = path.join(androidRoot, "app/src/main/res");
      writeFile(path.join(resDir, "drawable/larper_rounded_box.xml"), ROUNDED_BOX_XML);
      writeFile(path.join(resDir, "drawable/larper_pill_box.xml"), PILL_BOX_XML);

      writeFile(path.join(resDir, "xml/larper_tasks_widget_info.xml"), TASKS_INFO_XML);
      writeFile(path.join(resDir, "xml/larper_capture_widget_info.xml"), CAPTURE_INFO_XML);
      writeFile(path.join(resDir, "xml/larper_note_widget_info.xml"), NOTE_INFO_XML);

      writeFile(path.join(resDir, "layout/larper_tasks_widget.xml"), TASKS_LAYOUT_XML);
      writeFile(path.join(resDir, "layout/larper_capture_widget.xml"), CAPTURE_LAYOUT_XML);
      writeFile(path.join(resDir, "layout/larper_note_widget.xml"), NOTE_LAYOUT_XML);

      return cfg;
    },
  ]);

  return config;
};

module.exports = withLarperWidgets;
