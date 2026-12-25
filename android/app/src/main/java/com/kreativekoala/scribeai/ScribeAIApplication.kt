package com.kreativekoala.scribeai

import android.app.Application
import android.content.Context
import com.kreativekoala.paywallkit.manager.ExperimentManager
import com.kreativekoala.paywallkit.manager.PromoCodeManager
import com.kreativekoala.scribeai.lifecycle.FeedbackPrompts
import com.kreativekoala.scribeai.lifecycle.LifecycleReporter
import com.kreativekoala.scribeai.phone.VoipService
import com.kreativekoala.scribeai.service.FacebookSDKHelper
import com.kreativekoala.scribeai.service.TikTokHelper
import com.kreativekoala.scribeai.utils.FeatureFlags
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

class ScribeAIApplication : Application() {

    override fun onCreate() {
        super.onCreate()
        // Device facts on every UserSignalKit answer and counter (robot filtering, owner 2026-12-25). Evaluated on the sender's thread.
        com.kreativekoala.usersignal.WireExtras.supplier = { com.kreativekoala.ratingkit.DeviceTags.fields(this) }
        com.kreativekoala.scribeai.lifecycle.LifecycleSender.extras = { com.kreativekoala.ratingkit.DeviceTags.fields(this) }
        FailureReporter.init(this, "scribeai", "afr_4e157f1621b41e23192afbecf48be0f6", BuildConfig.VERSION_NAME)
        appContext = applicationContext
        TikTokHelper.initialize(this)
        FacebookSDKHelper.initialize(this)
        ExperimentManager.init(this)
        PromoCodeManager.init(this)
        VoipService.init(applicationContext)
        FeatureFlags.load(applicationContext)
        // Inert unless the lifecycle switch, endpoint, key and the person's Allow are all present (see lifecycle/LifecycleGate).
        FeedbackPrompts.attach(applicationContext)
        LifecycleReporter.init(applicationContext)
        // "Update available / What's new" card from the per-app changelog feed (RatingKit-Android :whatsnew).
        com.kreativekoala.whatsnew.WhatsNew.init(this)
        com.kreativekoala.whatsnew.WhatsNew.setEventListener { name, params ->
            com.kreativekoala.scribeai.utils.AnalyticsService.trackEvent(name, params)
        }
        // the Enjoy question (RatingKit-Android :enjoy): after any finished action (AnalyticsService.trackReachedValue), on a quiet
        // Home, never in the session of a review-card request (InAppReviewHelper.enjoyMayShow / noteEnjoyShown); its answer never
        // decides whether the card shows.
        com.kreativekoala.enjoy.Enjoy.init(
            this,
            com.kreativekoala.enjoy.Enjoy.Config(appName = getString(R.string.app_name), replyEmail = "support@kreativekoala.llc"),
        )
        // The ONE Enjoy listener (a second setEventListener call would replace it): Firebase Analytics plus the id-free
        // daily counters (feedback/RatingCounters.kt, app_lifecycle.prompt_counters).
        com.kreativekoala.scribeai.feedback.RatingCounters.init(this)
        com.kreativekoala.enjoy.Enjoy.setEventListener { name, params ->
            com.kreativekoala.scribeai.utils.FirebaseAnalyticsHelper.logEnjoyEvent(name, params)
            if (name == "enjoy_prompt_shown") com.kreativekoala.scribeai.utils.InAppReviewHelper.noteEnjoyShown()
            com.kreativekoala.scribeai.feedback.RatingCounters.onEnjoy(name, params)
        }
        CoroutineScope(SupervisorJob() + Dispatchers.IO).launch { FeatureFlags.refresh(applicationContext) }
    }

    companion object {
        // Exposed so non-Activity code (Retrofit interceptors etc.) can read
        // SharedPreferences without threading context through every call.
        lateinit var appContext: Context
            private set
    }
}
