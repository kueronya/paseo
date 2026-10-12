package sh.paseo.tvvoice

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class PaseoTVVoiceModule : Module() {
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
  }
}
