package com.kreativekoala.scribeai.ui.components

import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ContentPaste
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.VideoLibrary
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import com.kreativekoala.scribeai.R
import com.kreativekoala.scribeai.ui.theme.AccentRed
import com.kreativekoala.scribeai.ui.theme.DarkSurface
import com.kreativekoala.scribeai.ui.theme.Purple80
import com.kreativekoala.scribeai.ui.theme.TextPrimary
import com.kreativekoala.scribeai.ui.theme.TextSecondary
import com.kreativekoala.scribeai.ui.theme.TurboBorder
import com.kreativekoala.scribeai.utils.AnalyticsService
import com.kreativekoala.scribeai.utils.IncomingYouTubeLink
import com.kreativekoala.scribeai.utils.YouTubeLink
import kotlinx.coroutines.delay

/**
 * Home's front door: ScribeAI is used mostly to summarize a YouTube video, so that is the first thing on Home.
 *
 *  - Default: "Paste a YouTube link". The tap reads the clipboard (a user gesture). If a YouTube link is on it the
 *    summary starts; if not, a short hint explains how to copy one and the YouTube screen opens.
 *  - When a YouTube link is already on the clipboard the card offers "Summarize this video" instead. The clipboard is
 *    read only when Home comes to the foreground, once per copied item, and never in the background.
 *
 * Starting a summary hands the link to [IncomingYouTubeLink]; navigation to the YouTube screen happens there.
 * [onOpenYouTube] opens the screen with nothing waiting, for the case of no link on the clipboard.
 */
@Composable
fun YouTubeFrontDoor(
    notesCount: Int?,
    signedIn: Boolean,
    onOpenYouTube: () -> Unit,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val view = LocalView.current
    val lifecycleOwner = LocalLifecycleOwner.current

    var clipboardLink by remember { mutableStateOf<YouTubeLink.Match?>(null) }
    var clipboardStamp by remember { mutableStateOf(0L) }
    var resumeCount by remember { mutableStateOf(0) }

    // Foreground only: count a resume, the effect below does the check once the window has focus.
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) resumeCount++
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    // Android only lets the app that has focus read the clipboard, and at ON_RESUME the window may not have it yet.
    LaunchedEffect(resumeCount, signedIn) {
        if (!signedIn) return@LaunchedEffect
        var waited = 0
        while (!view.hasWindowFocus() && waited < 1500) {
            delay(100)
            waited += 100
        }
        if (!view.hasWindowFocus()) return@LaunchedEffect
        val found = ClipboardLinkReader.readIfNew(context, clipboardStamp)
        if (found != null) {
            clipboardStamp = found.stamp
            clipboardLink = found.link
        }
    }

    // One impression per time Home is shown (counted once the note list has loaded, so has_notes is true or false
    // for real), plus one more if the card switches to the clipboard offer: state "clipboard_link" = offer shown.
    val state = if (clipboardLink != null) "clipboard_link" else "paste"
    val notesLoaded = notesCount != null
    LaunchedEffect(signedIn, state, notesLoaded) {
        if (signedIn && notesCount != null) AnalyticsService.trackFrontDoorImpression(state, notesCount)
    }

    val link = clipboardLink
    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp)
            .clip(RoundedCornerShape(20.dp))
            .background(DarkSurface)
            .border(BorderStroke(1.dp, TurboBorder), RoundedCornerShape(20.dp))
            .padding(16.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
                modifier = Modifier.size(40.dp).clip(CircleShape).background(AccentRed),
                contentAlignment = Alignment.Center
            ) {
                Icon(Icons.Default.VideoLibrary, contentDescription = null, tint = Color.White, modifier = Modifier.size(22.dp))
            }
            Spacer(Modifier.size(12.dp))
            Column {
                Text(
                    stringResource(R.string.front_door_title),
                    color = TextPrimary,
                    fontSize = 18.sp,
                    fontWeight = FontWeight.Bold
                )
                Text(
                    if (link != null) stringResource(R.string.front_door_clipboard_found)
                    else stringResource(R.string.front_door_subtitle),
                    color = TextSecondary,
                    fontSize = 13.sp,
                    lineHeight = 18.sp
                )
            }
        }
        if (link != null) {
            Spacer(Modifier.height(10.dp))
            Text(
                shortLabel(link.url),
                color = TextSecondary,
                fontSize = 13.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
        Spacer(Modifier.height(14.dp))
        Button(
            onClick = {
                if (link != null) {
                    ClipboardLinkReader.markUsed(clipboardStamp)
                    clipboardLink = null
                    AnalyticsService.trackYoutubeLinkPasted("clipboard_card", valid = true)
                    IncomingYouTubeLink.offer(context, link.url, IncomingYouTubeLink.SOURCE_CLIPBOARD)
                } else {
                    // The tap is the user gesture that allows reading the clipboard.
                    val reading = ClipboardLinkReader.readNowWithText(context)
                    val pasted = reading.link
                    AnalyticsService.trackYoutubeLinkPasted("front_door", valid = pasted != null)
                    if (pasted == null) {
                        AnalyticsService.trackYoutubeLinkRejected("front_door", YouTubeLink.classifyRejection(reading.text), reading.text)
                    }
                    if (pasted != null) {
                        IncomingYouTubeLink.offer(context, pasted.url, IncomingYouTubeLink.SOURCE_PASTE_BUTTON)
                    } else {
                        Toast.makeText(context, R.string.front_door_no_link_on_clipboard, Toast.LENGTH_LONG).show()
                        onOpenYouTube()
                    }
                }
            },
            modifier = Modifier.fillMaxWidth().height(52.dp),
            colors = ButtonDefaults.buttonColors(containerColor = Purple80, contentColor = Color.White),
            shape = RoundedCornerShape(14.dp)
        ) {
            Icon(
                if (link != null) Icons.Default.PlayArrow else Icons.Default.ContentPaste,
                contentDescription = null,
                modifier = Modifier.size(20.dp)
            )
            Spacer(Modifier.size(8.dp))
            Text(
                if (link != null) stringResource(R.string.front_door_summarize_button)
                else stringResource(R.string.front_door_paste_button),
                fontSize = 16.sp,
                fontWeight = FontWeight.SemiBold
            )
        }
    }
}

/** "youtu.be/abc123" style label for a link, without the scheme or the tracking parameters. */
internal fun shortLabel(url: String): String =
    url.removePrefix("https://").removePrefix("http://").removePrefix("www.").substringBefore('&').take(60)

/** Reads the clipboard for a YouTube link. The link text is never logged or sent anywhere. */
internal object ClipboardLinkReader {
    class Found(val link: YouTubeLink.Match?, val stamp: Long)

    // The copy time of the last clip the person acted on, so a link that was already summarized is not offered again.
    @Volatile private var usedStamp = 0L

    fun markUsed(stamp: Long) {
        usedStamp = stamp
    }

    /**
     * On foreground: reads the clip only if it is a new text clip (its timestamp is not [seenStamp]). Checking the
     * description does not read the content, so an unchanged clipboard causes no system "pasted" notice.
     * Returns null when nothing needs updating.
     */
    fun readIfNew(context: Context, seenStamp: Long): Found? {
        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return null
        val desc = runCatching { cm.primaryClipDescription }.getOrNull() ?: return Found(null, 0L).takeIf { seenStamp != 0L }
        if (!desc.hasMimeType(ClipDescription.MIMETYPE_TEXT_PLAIN) && !desc.hasMimeType(ClipDescription.MIMETYPE_TEXT_HTML)) {
            return Found(null, desc.timestamp).takeIf { desc.timestamp != seenStamp }
        }
        val stamp = desc.timestamp
        if (stamp == seenStamp) return null
        if (stamp == usedStamp) return Found(null, stamp)
        return Found(readNow(context), stamp)
    }

    /** What a tap found: the link, and the text it came from (kept only to say why there was no link; never sent). */
    class Reading(val link: YouTubeLink.Match?, val text: CharSequence?)

    /** Reads the primary clip's text now. Call from a tap or from a focused, foreground screen only. */
    fun readNow(context: Context): YouTubeLink.Match? = readNowWithText(context).link

    fun readNowWithText(context: Context): Reading {
        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return Reading(null, null)
        val clip = runCatching { cm.primaryClip }.getOrNull() ?: return Reading(null, null)
        if (clip.itemCount == 0) return Reading(null, null)
        val text = runCatching { clip.getItemAt(0).coerceToText(context) }.getOrNull()
        return Reading(YouTubeLink.find(text), text)
    }
}
