package sh.paseo.tvvoice

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.speech.RecognizerIntent
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.lang.ref.WeakReference
import java.util.concurrent.atomic.AtomicInteger

private const val RECOGNITION_TIMEOUT_MS = 120_000L

class PaseoTVVoiceModule : Module() {
  private val mainHandler = Handler(Looper.getMainLooper())
  private var pendingRequest: VoiceRequest? = null

  override fun definition() = ModuleDefinition {
    Name("PaseoTVVoice")

    View(PaseoTVFocusView::class) {
      Prop("active") { view: PaseoTVFocusView, active: Boolean ->
        view.setActive(active)
      }
      GroupView<PaseoTVFocusView> {
        AddChildView { parent, child: android.view.View, index -> parent.addView(child, index) }
        GetChildCount { parent -> parent.childCount }
        GetChildViewAt { parent, index -> parent.getChildAt(index) }
        RemoveChildView { parent, child: android.view.View -> parent.removeView(child) }
        RemoveChildViewAt { parent, index -> parent.removeViewAt(index) }
      }
    }

    AsyncFunction("recognize") { promise: Promise ->
      startRecognition(promise)
    }.runOnQueue(Queues.MAIN)

    OnActivityResult { _, (requestCode, resultCode, intent) ->
      val request = pendingRequest ?: return@OnActivityResult
      if (request.requestCode != requestCode) {
        return@OnActivityResult
      }

      clearRequest()
      when (resultCode) {
        Activity.RESULT_CANCELED -> request.promise.resolve(null)
        Activity.RESULT_OK -> {
          val text = intent?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)
            ?.firstOrNull()?.trim()
          if (text.isNullOrEmpty()) {
            request.promise.reject("ERR_TV_VOICE_NO_SPEECH", "No speech was recognized. Try again.", null)
          } else {
            request.promise.resolve(text)
          }
        }
        else -> request.promise.reject("ERR_TV_VOICE_RECOGNITION_FAILED", "Android voice input failed. Try again.", null)
      }
    }

    OnActivityDestroys {
      rejectPending("ERR_TV_VOICE_INTERRUPTED", "Voice input was interrupted. Try again.")
    }

    OnDestroy {
      mainHandler.post {
        rejectPending("ERR_TV_VOICE_INTERRUPTED", "Voice input was interrupted. Try again.")
      }
    }
  }

  @Suppress("DEPRECATION")
  private fun startRecognition(promise: Promise) {
    if (pendingRequest != null) {
      promise.reject("ERR_TV_VOICE_BUSY", "Voice input is already open.", null)
      return
    }
    val activity = appContext.currentActivity
    if (activity == null || activity.isFinishing || activity.isDestroyed) {
      promise.reject("ERR_TV_VOICE_NO_ACTIVITY", "Open Paseo before starting voice input.", null)
      return
    }

    // Expo's contract launcher reuses its request code. Fresh codes prevent a late
    // result after a timeout from being delivered to the next voice request.
    val requestCode = nextRequestCode.getAndIncrement()
    if (requestCode > 0xffff) {
      promise.reject("ERR_TV_VOICE_REQUEST_LIMIT", "Restart Paseo to continue using voice input.", null)
      return
    }
    val timeout = Runnable {
      val request = pendingRequest ?: return@Runnable
      if (request.requestCode != requestCode) {
        return@Runnable
      }
      rejectPending("ERR_TV_VOICE_TIMEOUT", "Voice input timed out. Try again.")
      request.activity.get()?.finishActivity(requestCode)
    }
    pendingRequest = VoiceRequest(requestCode, promise, WeakReference(activity), timeout)
    mainHandler.postDelayed(timeout, RECOGNITION_TIMEOUT_MS)

    // Delegate capture to the system recognizer; a Bluetooth remote microphone
    // is not assumed to be available as an app-owned recording stream.
    val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
      .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
      .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
      .putExtra(RecognizerIntent.EXTRA_PROMPT, "Speak your Paseo message")
    try {
      activity.startActivityForResult(intent, requestCode)
    } catch (error: ActivityNotFoundException) {
      rejectPending("ERR_TV_VOICE_UNAVAILABLE", "No Android voice input app is available on this TV.", error)
    } catch (error: SecurityException) {
      rejectPending("ERR_TV_VOICE_DENIED", "Android did not allow voice input. Check the TV's voice settings.", error)
    } catch (error: RuntimeException) {
      rejectPending("ERR_TV_VOICE_START_FAILED", "Android could not start voice input. Try again.", error)
    }
  }

  private fun clearRequest() {
    pendingRequest?.let { mainHandler.removeCallbacks(it.timeout) }
    pendingRequest = null
  }

  private fun rejectPending(code: String, message: String, cause: Throwable? = null) {
    val request = pendingRequest ?: return
    clearRequest()
    request.promise.reject(code, message, cause)
  }

  private data class VoiceRequest(
    val requestCode: Int,
    val promise: Promise,
    val activity: WeakReference<Activity>,
    val timeout: Runnable
  )

  private companion object {
    val nextRequestCode = AtomicInteger(0x6000)
  }
}
