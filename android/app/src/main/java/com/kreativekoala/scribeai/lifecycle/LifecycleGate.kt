package com.kreativekoala.scribeai.lifecycle

import com.google.gson.JsonParser

/** What the user chose about the anonymous usage record. */
enum class ConsentState { UNSET, GRANTED, DECLINED }

/** Which consent screen, if any, is due. */
enum class ConsentPrompt { NONE, ASK, REASK }

/**
 * The single place that decides whether any lifecycle code may run or send. Everything must hold:
 * an https endpoint and a key compiled in (both empty in the default build), a switch is on (local override, else the remote
 * value from GET /api/config/features, else the build default, which is OFF), AND the user accepted the current wording.
 *
 * ScribeAI had no analytics opt-in before this feature (Firebase Analytics and the first-party event stream run for everyone),
 * so this is its own opt-in: nothing in this package runs, stores or sends anything until the person taps Allow on text that
 * names exactly what is sent. A wording change bumps [WORDING_VERSION] and asks again.
 */
object LifecycleGate {
    /** Bump when the consent text changes in a way that adds or changes what is sent. */
    const val WORDING_VERSION = 1

    /** The switch part only: would the feature run if the user had agreed? Decides whether the consent dialog may be shown. */
    fun featureOn(baseUrl: String, appKey: String, override: Boolean?, remote: Boolean?, buildDefault: Boolean): Boolean {
        if (LifecycleSender.validUrl(baseUrl, "heartbeat") == null || appKey.isBlank()) return false
        return override ?: remote ?: buildDefault
    }

    fun consentGranted(state: ConsentState, acceptedVersion: Int): Boolean =
        state == ConsentState.GRANTED && acceptedVersion >= WORDING_VERSION

    fun active(
        baseUrl: String, appKey: String, state: ConsentState, acceptedVersion: Int,
        override: Boolean?, remote: Boolean?, buildDefault: Boolean,
    ): Boolean = featureOn(baseUrl, appKey, override, remote, buildDefault) && consentGranted(state, acceptedVersion)

    /**
     * ASK: nothing chosen yet. REASK: the person said yes to older wording. Declined people are not asked again (they can turn
     * it on from the menu). Never asks while the feature is off.
     */
    fun prompt(featureOn: Boolean, state: ConsentState, acceptedVersion: Int): ConsentPrompt = when {
        !featureOn -> ConsentPrompt.NONE
        state == ConsentState.UNSET -> ConsentPrompt.ASK
        state == ConsentState.GRANTED && acceptedVersion < WORDING_VERSION -> ConsentPrompt.REASK
        else -> ConsentPrompt.NONE
    }

    /**
     * `{"data":{"lifecycle":true}}` from GET /api/config/features (same envelope as the other flags). Absent or not a literal
     * boolean gives null, meaning "follow the build default" (OFF).
     */
    fun parseRemote(body: String?): Boolean? = try {
        val el = JsonParser.parseString(body ?: "").asJsonObject.getAsJsonObject("data")?.get("lifecycle")
        if (el != null && el.isJsonPrimitive && el.asJsonPrimitive.isBoolean) el.asBoolean else null
    } catch (e: Exception) {
        null
    }
}
