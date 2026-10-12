package sh.paseo.tvvoice

import android.content.Context
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

class PaseoTVFocusView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  init {
    isFocusable = false
    descendantFocusability = FOCUS_BLOCK_DESCENDANTS
  }

  fun setActive(active: Boolean) {
    // WebView exposes its own focusable descendants. RN's wrapper focusable prop
    // cannot keep D-pad navigation outside the page while preview mode is off.
    descendantFocusability = if (active) FOCUS_AFTER_DESCENDANTS else FOCUS_BLOCK_DESCENDANTS
    if (!active) findFocus()?.clearFocus()
  }
}
