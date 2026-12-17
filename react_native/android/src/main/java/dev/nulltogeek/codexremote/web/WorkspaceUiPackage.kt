package dev.nulltogeek.codexremote.web

import android.graphics.Rect
import android.view.View
import android.view.MotionEvent
import android.view.ViewConfiguration
import kotlin.math.abs
import android.view.accessibility.AccessibilityManager
import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.shell.MainReactPackage
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.ViewManager
import com.facebook.react.views.scroll.ReactHorizontalScrollView
import com.facebook.react.views.scroll.ReactHorizontalScrollViewManager
import com.facebook.react.views.scroll.ReactScrollView
import com.facebook.react.views.scroll.ReactScrollViewManager

// Touch focus and layout passes can ask ScrollView to reveal an entire message.
// Keep explicit keyboard and accessibility navigation available.
private fun View.keepTouchScrollPosition() = isInTouchMode &&
    context.getSystemService(AccessibilityManager::class.java)?.isTouchExplorationEnabled != true

private enum class Axis { Pending, Horizontal, Vertical }

private class WorkspaceScrollView(context: ThemedReactContext) : ReactScrollView(context) {
    private val slop = ViewConfiguration.get(context).scaledTouchSlop
    private var axis = Axis.Vertical
    private var downX = 0f
    private var downY = 0f

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                val inDrawer = generateSequence(parent) { it.parent }.filterIsInstance<View>().any {
                    it.getTag(com.facebook.react.R.id.view_tag_native_id) == "workspace-drawer"
                }
                axis = if (inDrawer) Axis.Pending else Axis.Vertical
                downX = event.rawX
                downY = event.rawY
                // Stop a coasting transcript before ScrollView can claim this new touch.
                if (inDrawer) abortAnimation()
            }
            MotionEvent.ACTION_MOVE -> if (axis == Axis.Pending) {
                val dx = abs(event.rawX - downX)
                val dy = abs(event.rawY - downY)
                if (dx > slop && dx > 1.4f * dy) axis = Axis.Horizontal
                else if (dy > slop) axis = Axis.Vertical
            }
            MotionEvent.ACTION_POINTER_DOWN -> axis = Axis.Vertical
        }
        return super.dispatchTouchEvent(event)
    }

    override fun onInterceptTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_MOVE && axis != Axis.Vertical) return false
        return super.onInterceptTouchEvent(event)
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_MOVE && axis != Axis.Vertical) return true
        if (event.actionMasked == MotionEvent.ACTION_UP && axis == Axis.Horizontal) {
            val cancel = MotionEvent.obtain(event)
            cancel.action = MotionEvent.ACTION_CANCEL
            try { return super.onTouchEvent(cancel) } finally { cancel.recycle() }
        }
        return super.onTouchEvent(event)
    }

    override fun computeScrollDeltaToGetChildRectOnScreen(rect: Rect): Int =
        if (keepTouchScrollPosition()) 0 else super.computeScrollDeltaToGetChildRectOnScreen(rect)
}

private class VerticalScrollManager : ReactScrollViewManager() {
    override fun createViewInstance(context: ThemedReactContext): ReactScrollView = WorkspaceScrollView(context)
}

private class HorizontalScrollManager : ReactHorizontalScrollViewManager() {
    override fun createViewInstance(context: ThemedReactContext): ReactHorizontalScrollView =
        object : ReactHorizontalScrollView(context) {
            override fun computeScrollDeltaToGetChildRectOnScreen(rect: Rect): Int =
                if (keepTouchScrollPosition()) 0 else super.computeScrollDeltaToGetChildRectOnScreen(rect)
        }
}

internal class WorkspaceUiPackage : BaseReactPackage() {
    private val standard = MainReactPackage()
    override fun getModule(name: String, reactContext: ReactApplicationContext) = standard.getModule(name, reactContext)
    override fun getReactModuleInfoProvider() = standard.getReactModuleInfoProvider()
    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
        standard.createViewManagers(reactContext).map { manager ->
            when (manager) {
                is ReactScrollViewManager -> VerticalScrollManager()
                is ReactHorizontalScrollViewManager -> HorizontalScrollManager()
                else -> manager
            }
        }
}
