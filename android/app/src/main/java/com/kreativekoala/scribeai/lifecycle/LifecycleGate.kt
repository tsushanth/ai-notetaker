package com.kreativekoala.scribeai.lifecycle

import com.google.gson.JsonParser

/**
 * What the person chose. UNSET = nothing chosen (outside the opt-in regions the record is then ON by default once the notice has been
 * shown). GRANTED = tapped Allow or switched it on. DECLINED = tapped Not now or switched it off.
 */
enum class ConsentState { UNSET, GRANTED, DECLINED }

/**
 * Which notice is due. NOTICE: one-time, dismissible, non-blocking information (outside the opt-in regions).
 * ASK / REASK: Allow / Not now, and nothing is sent until Allow (EEA, UK, Switzerland, or country unknown).
 */
enum class ConsentPrompt { NONE, NOTICE, ASK, REASK }

/**
 * Where the heartbeat needs an explicit Allow (owner decision 2026-12-11: notice-only everywhere else): the EEA, the UK and Switzerland.
 * The device's own country signals are used (locale country, SIM country, network country). Fail closed: if any signal is in the list,
 * or if no signal gives a valid country, the device is treated as being in the region.
 */
object OptInRegion {
    /** EU 27 + Iceland, Liechtenstein, Norway (EEA), United Kingdom, Switzerland, the Crown Dependencies, and the EU's outermost regions that have their own code. */
    val COUNTRIES: Set<String> = setOf(
        "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE",
        "IS", "LI", "NO", "GB", "CH", "GG", "JE", "IM", "GP", "MQ", "GF", "RE", "YT",
    )

    /** [signals]: raw country codes from the locale, the SIM and the network (any may be null or blank). */
    fun required(signals: List<String?>): Boolean {
        val valid = signals.mapNotNull { it?.trim()?.uppercase()?.takeIf { c -> c.length == 2 && c.all { ch -> ch in 'A'..'Z' } } }
        return valid.isEmpty() || valid.any { it in COUNTRIES }
    }
}

/**
 * The single place that decides whether any lifecycle code may run or send. Everything must hold:
 * an https endpoint and a key compiled in (both empty in the default build), a switch is on (local override, else the remote
 * value from GET /api/config/features, else the build default, which is OFF), AND [permitted] (the person's side).
 */
object LifecycleGate {
    /** Bump when the notice or consent text changes in a way that adds or changes what is sent. */
    const val WORDING_VERSION = 1

    /** The switch part only: would the feature run if the person allowed it? Decides whether any notice or the menu entry may show. */
    fun featureOn(baseUrl: String, appKey: String, override: Boolean?, remote: Boolean?, buildDefault: Boolean): Boolean {
        if (LifecycleSender.validUrl(baseUrl, "heartbeat") == null || appKey.isBlank()) return false
        return override ?: remote ?: buildDefault
    }

    /**
     * The person's side. Switched off or Not now: never. Allowed (tapped Allow, or switched on in the menu) under the current wording:
     * yes, anywhere. Nothing chosen: yes only outside the opt-in regions and only once the notice for the current wording has been shown.
     */
    fun permitted(optInRegion: Boolean, state: ConsentState, acceptedVersion: Int, noticeVersion: Int): Boolean = when (state) {
        ConsentState.DECLINED -> false
        ConsentState.GRANTED -> acceptedVersion >= WORDING_VERSION
        ConsentState.UNSET -> !optInRegion && noticeVersion >= WORDING_VERSION
    }

    fun active(
        baseUrl: String, appKey: String, optInRegion: Boolean, state: ConsentState, acceptedVersion: Int, noticeVersion: Int,
        override: Boolean?, remote: Boolean?, buildDefault: Boolean,
    ): Boolean = featureOn(baseUrl, appKey, override, remote, buildDefault) && permitted(optInRegion, state, acceptedVersion, noticeVersion)

    /** The `basis` field of the heartbeat: how this person came to be sending. */
    fun basis(state: ConsentState): String = if (state == ConsentState.GRANTED) HeartbeatPayload.BASIS_OPT_IN else HeartbeatPayload.BASIS_NOTICE

    /**
     * Opt-in region: ASK until the person chooses, REASK if they allowed older wording. Elsewhere: NOTICE once (until it has been shown),
     * unless they already chose. Never while the feature is off. People who said Not now / switched off are left alone.
     */
    fun prompt(featureOn: Boolean, optInRegion: Boolean, state: ConsentState, acceptedVersion: Int, noticeVersion: Int): ConsentPrompt = when {
        !featureOn || state == ConsentState.DECLINED -> ConsentPrompt.NONE
        state == ConsentState.GRANTED -> if (acceptedVersion < WORDING_VERSION) ConsentPrompt.REASK else ConsentPrompt.NONE
        optInRegion -> ConsentPrompt.ASK
        noticeVersion < WORDING_VERSION -> ConsentPrompt.NOTICE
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
