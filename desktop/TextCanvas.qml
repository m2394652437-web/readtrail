pragma ComponentBehavior: Bound
import QtQuick
import QtCore

Rectangle {
    id: root
    color: textBridge ? textBridge.bg : "#f8f6ef"
    clip: true
    focus: true

    readonly property int defaultFontSize: 20
    readonly property int readingFontSize: textBridge ? textBridge.fontSize : defaultFontSize
    // Start from the fitted column so zooming out also narrows it in small windows.
    readonly property real basePaperWidth: Math.min(root.width, textBridge ? textBridge.readingWidth : 960)
    readonly property real paperWidth: Math.min(root.width, basePaperWidth * readingFontSize / defaultFontSize)
    readonly property real padX: Math.max(18, Math.min(48, Math.round(paperWidth * 0.06)))
    readonly property real contentWidth: Math.max(120, paperWidth - padX * 2)

    property real ctrlWheelAccum: 0
    property int pendingWheelFontSize: 0
    property int popupBlockIndex: -1
    property int popupEndBlockIndex: -1
    property int popupSelStart: 0
    property int popupSelEnd: 0
    property int popupEndSelEnd: 0
    property string popupSelectedText: ""
    property bool draftSelection: false
    property bool popupHasUnderline: false
    property rect translationAnchor
    property real popupX: 0
    property real popupY: 0
    property bool popupVisible: false
    property var activeEditor: null

    // Cross-paragraph selection state
    property bool crossSelActive: false
    property bool crossSelDragging: false
    property int selAnchorBlock: -1
    property int selAnchorPos: 0
    property int selFocusBlock: -1
    property int selFocusPos: 0
    property string hoveredVocabText: ""
    property bool hoveredVocabVisible: false
    property real hoveredVocabAnchorX: 0
    property real hoveredVocabAnchorY: 0
    property real hoveredVocabSpanWidth: 0

    HoverHandler {
        id: rootHover
    }

    readonly property int polishMode: textBridge ? textBridge.polishMode : 0
    readonly property bool reportPolish: visible && polishMode !== 0 && textBridge && !textBridge.loading
    property int expandedOriginal: -1
    property int polishMenuBlock: -1
    property var polishMenuOrder: ["retry", "other", "compare"]
    readonly property var selectionKeys: ["note", "vocab", "underline", "delUnderline", "ask", "translate", "polish", "copy"]
    property var hiddenActions: []
    property var selectionMenuOrder: selectionKeys.slice()
    property url menuSettingsFile: StandardPaths.writableLocation(StandardPaths.ConfigLocation) + "/readtrail/selection-menu.ini"
    Settings {
        id: menuSettings
        location: root.menuSettingsFile
    }
    function saveHiddenActions(keys) {
        hiddenActions = keys
        menuSettings.setValue("hidden", keys.join(","))
        menuSettings.sync()
    }
    onPopupVisibleChanged: {
        selectionPopup.customizing = false
        if (popupVisible) {
            menuSettings.sync()
            hiddenActions = menuSettings.value("hidden", "").split(",").filter(k => selectionKeys.includes(k))
            const saved = menuSettings.value("order", "").split(",")
            const order = saved.filter((k, i) => selectionKeys.includes(k) && saved.indexOf(k) === i)
            selectionMenuOrder = order.concat(selectionKeys.filter(k => !order.includes(k)))
        } else if (popupRow.dragActive) {
            popupRow.finishDrag(false)
        }
    }

    readonly property var polishMenuLabels: ({
        retry: "重新润色",
        other: "用其他模型润色",
        compare: "对比与恢复版本"
    })

    function scheduleViewport() {
        if (reportPolish) viewportTimer.restart()
    }

    function resetViewport() {
        polishMenuBlock = -1
        expandedOriginal = -1
        viewportTimer.first = -1
        scheduleViewport()
    }

    onPolishModeChanged: resetViewport()
    onReportPolishChanged: resetViewport()

    Timer {
        id: viewportTimer
        interval: 150
        property int first: -1
        property int last: -1
        onTriggered: {
            if (!root.reportPolish || !listView.count || listView.width <= 0 || listView.height <= 0) return
            // The viewport edges can fall in margins. Check instantiated rows,
            // excluding the offscreen cache and ListView's other child items.
            const top = listView.contentY
            const bottom = top + listView.height
            let start = listView.count
            let end = -1
            for (const item of listView.contentItem.children) {
                if (item.blockIndex === undefined || item.y >= bottom || item.y + item.height <= top) continue
                start = Math.min(start, item.blockIndex)
                end = Math.max(end, item.blockIndex)
            }
            if (end < start || (first === start && last === end)) return
            first = start
            last = end
            textBridge.polishViewport(start, end)
        }
    }

    function resetWheelZoom() {
        ctrlWheelAccum = 0
        pendingWheelFontSize = 0
    }

    onVisibleChanged: {
        if (visible) return
        resetWheelZoom()
        scrollMotion.cancel()
    }

    FrameAnimation {
        running: root.pendingWheelFontSize > 0
        onTriggered: {
            const size = root.pendingWheelFontSize
            root.pendingWheelFontSize = 0
            if (textBridge) textBridge.setFontSize(size)
        }
    }

    function normalizedCrossSel() {
        if (selAnchorBlock < 0 || selFocusBlock < 0) return null
        if (selFocusBlock < selAnchorBlock || (selFocusBlock === selAnchorBlock && selFocusPos < selAnchorPos)) {
            return {
                startBlock: selFocusBlock, startPos: selFocusPos,
                endBlock: selAnchorBlock, endPos: selAnchorPos
            }
        }
        return {
            startBlock: selAnchorBlock, startPos: selAnchorPos,
            endBlock: selFocusBlock, endPos: selFocusPos
        }
    }

    function applyCrossSelToEditor(blockIdx, ed) {
        if (!ed || !ed.visible) return
        const range = normalizedCrossSel()
        if (!crossSelActive || !range || blockIdx < range.startBlock || blockIdx > range.endBlock) {
            if (ed.selectionStart !== ed.selectionEnd) ed.deselect()
            return
        }
        const from = blockIdx === range.startBlock ? Math.max(0, Math.min(range.startPos, ed.length)) : 0
        const to = blockIdx === range.endBlock ? Math.max(0, Math.min(range.endPos, ed.length)) : ed.length
        if (from < to) ed.select(from, to)
        else ed.deselect()
    }

    function updateAllVisibleSelections() {
        if (!listView || !listView.contentItem) return
        const items = listView.contentItem.children
        for (let i = 0; i < items.length; ++i) {
            const d = items[i]
            if (d && d.blockIndex !== undefined && d.bodyEditor) {
                applyCrossSelToEditor(d.blockIndex, d.bodyEditor)
            }
        }
    }

    function clearCrossSelection() {
        crossSelActive = false
        crossSelDragging = false
        selAnchorBlock = -1
        selAnchorPos = 0
        selFocusBlock = -1
        selFocusPos = 0
        updateAllVisibleSelections()
    }

    function findDelegateAtListY(listY) {
        if (!listView || !listView.contentItem) return null
        const contentY = listView.contentY + listY
        let best = null
        let bestDist = 1e9
        const items = listView.contentItem.children
        for (let i = 0; i < items.length; ++i) {
            const d = items[i]
            if (!d || d.blockIndex === undefined || !d.bodyEditor || !d.bodyEditor.visible) continue
            if (contentY >= d.y && contentY <= d.y + d.height) return d
            const dist = contentY < d.y ? (d.y - contentY) : (contentY - (d.y + d.height))
            if (dist < bestDist) {
                bestDist = dist
                best = d
            }
        }
        return best
    }

    function collectCrossSelText() {
        const range = normalizedCrossSel()
        if (!range || !textBridge) return ""
        const parts = []
        for (let b = range.startBlock; b <= range.endBlock; ++b) {
            const raw = textBridge.blockPlainText(b)
            if (!raw || raw.length === 0) continue
            const from = b === range.startBlock ? Math.max(0, Math.min(range.startPos, raw.length)) : 0
            const to = b === range.endBlock ? Math.max(0, Math.min(range.endPos, raw.length)) : raw.length
            if (from < to) parts.push(raw.slice(from, to))
        }
        return parts.join("\n\n")
    }

    function showCrossSelectionPopup(anchorEd) {
        const range = normalizedCrossSel()
        if (!range) { hidePopup(); return }
        const selText = collectCrossSelText()
        if (!selText || selText.length === 0) { hidePopup(); return }
        draftSelection = false
        activeEditor = anchorEd || null
        popupBlockIndex = range.startBlock
        popupEndBlockIndex = range.endBlock
        popupSelStart = range.startPos
        popupSelEnd = range.endPos
        popupEndSelEnd = range.endPos
        popupSelectedText = selText
        popupHasUnderline = textBridge && typeof textBridge.hasUnderlineInRange === "function"
            ? textBridge.hasUnderlineInRange(range.startBlock, range.startPos, range.endBlock, range.endPos)
            : false

        const endDel = findDelegateAtListY(0)
        let targetDel = null
        if (listView && listView.contentItem) {
            const items = listView.contentItem.children
            for (let i = 0; i < items.length; ++i) {
                const d = items[i]
                if (d && d.blockIndex === range.endBlock && d.bodyEditor) { targetDel = d; break }
            }
        }
        const ed = targetDel ? targetDel.bodyEditor : (anchorEd || (endDel ? endDel.bodyEditor : null))
        const estW = selectionPopup.width
        const estH = selectionPopup.height
        translationAnchor = Qt.rect(root.width / 2, root.height / 2, 1, 1)
        if (ed) {
            const pos = targetDel ? Math.max(0, Math.min(range.endPos, ed.length)) : ed.length
            const rect = ed.positionToRectangle(pos)
            const mapped = ed.mapToItem(root, rect.x, rect.y)
            translationAnchor = Qt.rect(mapped.x, mapped.y, 1, rect.height)
            const belowY = mapped.y + rect.height + 8
            const aboveY = mapped.y - estH - 8
            popupX = Math.max(8, Math.min(root.width - estW - 8, Math.round(mapped.x - estW / 2)))
            popupY = (belowY + estH <= root.height - 8) ? belowY : Math.max(8, aboveY)
        } else {
            popupX = Math.max(8, Math.round((root.width - estW) / 2))
            popupY = Math.max(8, root.height - estH - 24)
        }
        popupVisible = true
    }

    function hidePopup() {
        popupVisible = false
        popupSelectedText = ""
        popupBlockIndex = -1
        popupEndBlockIndex = -1
        popupEndSelEnd = 0
        hoveredVocabVisible = false
    }

    function clearSelectionAndHide() {
        if (crossSelActive) clearCrossSelection()
        if (activeEditor) {
            activeEditor.deselect()
            activeEditor = null
        }
        hidePopup()
    }

    function showSelectionPopup(editor, blockIdx, selStart, selEnd, selText, isDraft = false) {
        if (!editor || !selText || selText.length === 0 || selStart === selEnd) {
            hidePopup()
            return
        }
        draftSelection = isDraft
        activeEditor = editor
        popupBlockIndex = blockIdx
        popupEndBlockIndex = blockIdx
        popupSelStart = Math.min(selStart, selEnd)
        popupSelEnd = Math.max(selStart, selEnd)
        popupEndSelEnd = popupSelEnd
        popupSelectedText = selText
        popupHasUnderline = !isDraft && textBridge ? textBridge.hasUnderlineInSelection(blockIdx, popupSelStart, popupSelEnd) : false

        const anchorPos = (editor.cursorPosition >= popupSelStart && editor.cursorPosition <= popupSelEnd)
            ? editor.cursorPosition
            : popupSelEnd
        const rect = editor.positionToRectangle(anchorPos)
        const mapped = editor.mapToItem(root, rect.x, rect.y)
        const other = editor.positionToRectangle(anchorPos === popupSelEnd ? popupSelStart : popupSelEnd)
        const sameLine = other.y === rect.y
        translationAnchor = Qt.rect(sameLine ? mapped.x + Math.min(0, other.x - rect.x) : mapped.x,
                                    mapped.y, sameLine ? Math.max(1, Math.abs(other.x - rect.x)) : 1, rect.height)
        const estW = selectionPopup.width
        const estH = selectionPopup.height
        const aboveY = mapped.y - estH - 8
        const belowY = mapped.y + rect.height + 8
        const preferBelow = (anchorPos === popupSelEnd && anchorPos > popupSelStart)
        popupX = Math.max(8, Math.min(root.width - estW - 8, Math.round(mapped.x - estW / 2)))
        if (preferBelow) {
            popupY = (belowY + estH <= root.height - 8) ? belowY : Math.max(8, aboveY)
        } else {
            popupY = (aboveY >= 8) ? aboveY : Math.min(root.height - estH - 8, belowY)
        }
        popupVisible = true
    }

    function handleScrollArrow(event) {
        if (event.modifiers !== Qt.NoModifier ||
            (event.key !== Qt.Key_Up && event.key !== Qt.Key_Down)) return false
        event.accepted = true
        scrollByPixels(event.key === Qt.Key_Down ? 40 : -40)
        return true
    }

    function scrollByPixels(distance) {
        if (!listView.count) return
        hidePopup()
        listView.cancelFlick()
        scrollMotion.scrollBy(distance, 0.16)
    }

    function scrollByPage(direction) {
        const step = Math.max(120, Math.round(listView.height * 0.86))
        scrollByPixels(direction * step)
    }

    function reportTopBlock() {
        if (!textBridge || listView.count <= 0) return
        const y = Math.max(listView.originY, listView.contentY + 24)
        const idx = listView.indexAt(listView.width * 0.5, y)
        if (idx >= 0) {
            textBridge.reportVisibleBlock(idx)
        }
    }

    // Centered Web-style paper column with 1px left/right hairlines
    Rectangle {
        id: paperBackdrop
        anchors.top: parent.top
        anchors.bottom: parent.bottom
        anchors.horizontalCenter: parent.horizontalCenter
        width: root.paperWidth
        color: textBridge ? textBridge.paper : "#efede4"

        Rectangle {
            anchors.top: parent.top
            anchors.bottom: parent.bottom
            anchors.left: parent.left
            width: 1
            color: textBridge ? textBridge.line : "#e4dfd3"
        }

        Rectangle {
            anchors.top: parent.top
            anchors.bottom: parent.bottom
            anchors.right: parent.right
            width: 1
            color: textBridge ? textBridge.line : "#e4dfd3"
        }
    }

    ListView {
        id: listView
        Keys.onPressed: function(event) { root.handleScrollArrow(event) }
        anchors.fill: parent
        model: textBridge ? textBridge.blockModel : null
        cacheBuffer: 1200
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        topMargin: 36
        bottomMargin: Math.max(160, Math.round(root.height * 0.55))
        flickDeceleration: 2800
        maximumFlickVelocity: 3200
        reuseItems: false

        readonly property real minimumY: originY - topMargin
        readonly property real maximumY: Math.max(minimumY, originY + contentHeight + bottomMargin - height)

        onDragStarted: scrollMotion.cancel()
        onHeightChanged: {
            scrollMotion.cancel()
            root.scheduleViewport()
        }
        onWidthChanged: root.scheduleViewport()
        onCountChanged: root.scheduleViewport()

        onContentYChanged: {
            root.polishMenuBlock = -1
            if (root.popupVisible) root.hidePopup()
            reportTimer.start()
            root.scheduleViewport()
        }

        // Ctrl + Wheel zoom (120-unit accumulator -> ±2px fontSize)
        WheelHandler {
            id: ctrlZoomHandler
            acceptedModifiers: Qt.ControlModifier
            acceptedDevices: PointerDevice.Mouse | PointerDevice.TouchPad
            onWheel: function(event) {
                event.accepted = true
                const delta = event.angleDelta.y || event.pixelDelta.y * 2
                if (delta === 0) return
                scrollMotion.cancel()
                root.hidePopup()
                root.ctrlWheelAccum += delta
                const steps = Math.trunc(root.ctrlWheelAccum / 120)
                if (steps !== 0 && textBridge) {
                    root.ctrlWheelAccum -= steps * 120
                    const currentSize = textBridge.fontSize
                    const baseSize = root.pendingWheelFontSize || currentSize
                    const nextSize = textBridge.boundedFontSize(baseSize + steps * 2)
                    root.pendingWheelFontSize = nextSize === currentSize ? 0 : nextSize
                }
            }
        }

        ReaderScroll {
            id: scrollMotion
            view: listView
            minimum: listView.minimumY
            maximum: listView.maximumY
        }

        WheelHandler {
            id: scrollWheelHandler
            acceptedModifiers: Qt.NoModifier
            acceptedDevices: PointerDevice.Mouse | PointerDevice.TouchPad
            enabled: listView.count > 0
            onWheel: function(event) {
                event.accepted = true
                const pixels = event.pixelDelta.y
                const angle = event.angleDelta.y
                const useAngle = pixels === 0 || (Math.abs(pixels) < 30 && Math.abs(angle) >= 120)
                if ((useAngle ? angle : pixels) === 0) return
                root.hidePopup()
                listView.cancelFlick()
                if (useAngle) {
                    scrollMotion.scrollByAngle(-angle)
                } else {
                    // Pixel deltas already include the trackpad's momentum.
                    scrollMotion.cancel()
                    listView.contentY = Math.max(listView.minimumY,
                        Math.min(listView.maximumY, listView.contentY - pixels))
                }
            }
        }

        delegate: Item {
            id: blockDelegate
            required property string plainText
            required property string richHtml
            required property int blockIndex
            readonly property alias bodyEditor: editor
            required property int headingLevel
            required property bool isBlank
            required property var images

            width: listView.width
            height: contentCol.implicitHeight + bottomGap

            onHeightChanged: root.scheduleViewport()
            readonly property string polished: {
                if (!root.polishMode || !textBridge || isBlank) return ""
                // The invokable itself has no change notification.
                textBridge.polishRevision
                return textBridge.polishedText(blockIndex)
            }

            readonly property real baseSize: root.readingFontSize
            readonly property real topGap: headingLevel > 0 ? Math.round(baseSize * 0.9) : 0
            readonly property real bottomGap: isBlank
                ? Math.max(8, Math.round(baseSize * 0.55))
                : (headingLevel > 0 ? Math.round(baseSize * 0.55) : Math.round(baseSize * 0.5))

            Column {
                id: contentCol
                anchors.horizontalCenter: parent.horizontalCenter
                y: blockDelegate.topGap
                width: root.contentWidth
                spacing: 10

                Repeater {
                    model: blockDelegate.images
                    delegate: Item {
                        required property var modelData
                        width: contentCol.width
                        height: img.height + 12

                        readonly property real naturalW: modelData.width > 0 ? modelData.width : img.implicitWidth
                        readonly property real naturalH: modelData.height > 0 ? modelData.height : img.implicitHeight
                        readonly property real targetW: naturalW > 0 ? Math.min(contentCol.width, naturalW) : contentCol.width
                        readonly property real targetH: (naturalW > 0 && naturalH > 0)
                            ? Math.max(24, Math.round(targetW * (naturalH / naturalW)))
                            : Math.max(24, img.implicitHeight)

                        Image {
                            id: img
                            anchors.horizontalCenter: parent.horizontalCenter
                            y: 6
                            width: parent.targetW
                            height: parent.targetH
                            // Qt applies the screen scale. Bucket logical widths so
                            // resizing the window does not reload every pixel step.
                            sourceSize.width: modelData.width > 0 && modelData.height > 0
                                ? Math.min(modelData.width, Math.max(1, Math.ceil(parent.targetW / 128)) * 128)
                                : -1
                            source: modelData.url
                            asynchronous: true
                            cache: true
                            fillMode: Image.PreserveAspectFit
                            smooth: true
                        }
                    }
                }

                TextEdit {
                    id: draftEditor
                    objectName: "draftEditor"
                    width: contentCol.width
                    visible: blockDelegate.polished.length > 0
                    readOnly: true
                    selectByMouse: true
                    textFormat: TextEdit.RichText
                    wrapMode: TextEdit.Wrap
                    renderType: TextEdit.NativeRendering
                    font: editor.font
                    color: editor.color
                    selectionColor: editor.selectionColor
                    selectedTextColor: editor.selectedTextColor
                    // Rich text supplies the reader's line spacing. The draft itself is plain text.
                    text: {
                        const spacing = Math.round(100 * (textBridge ? textBridge.lineHeight : 1.85))
                        const body = blockDelegate.polished.replace(/&/g, "&amp;")
                            .replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r?\n/g, "<br>")
                        return '<p style="line-height:' + spacing + '%;margin:0;white-space:pre-wrap;">' + body + '</p>'
                    }

                    TapHandler {
                        enabled: root.polishMode === 1
                        onTapped: {
                            if (draftEditor.selectedText.length) return
                            root.clearSelectionAndHide()
                            root.expandedOriginal = root.expandedOriginal === blockDelegate.blockIndex
                                ? -1 : blockDelegate.blockIndex
                        }
                    }

                    onSelectionStartChanged: draftPopupTimer.restart()
                    onSelectionEndChanged: draftPopupTimer.restart()
                    onVisibleChanged: if (!visible && root.activeEditor === draftEditor) root.clearSelectionAndHide()
                    Timer {
                        id: draftPopupTimer
                        interval: 110
                        onTriggered: {
                            if (draftEditor.visible && draftEditor.selectedText.length) {
                                root.showSelectionPopup(draftEditor, blockDelegate.blockIndex,
                                    draftEditor.selectionStart, draftEditor.selectionEnd,
                                    draftEditor.selectedText, true)
                            } else if (root.activeEditor === draftEditor) {
                                root.hidePopup()
                            }
                        }
                    }
                }

                Rectangle {
                    visible: blockDelegate.polished.length > 0 && editor.visible
                    width: contentCol.width
                    height: 1
                    color: textBridge ? textBridge.line : "#e4dfd3"
                }

                // Only the original editor owns offsets for notes and highlights.
                TextEdit {
                    id: editor
                    width: contentCol.width
                    visible: (!blockDelegate.isBlank || blockDelegate.images.length === 0)
                        && (root.polishMode !== 1 || !blockDelegate.polished
                            || root.expandedOriginal === blockDelegate.blockIndex
                            || selectionStart !== selectionEnd)
                    readOnly: true
                    selectByMouse: true
                    persistentSelection: root.crossSelActive
                    textFormat: TextEdit.RichText
                    // Avoid generating distance fields for new glyphs during fast scrolling.
                    renderType: TextEdit.NativeRendering
                    wrapMode: TextEdit.Wrap
                    text: blockDelegate.richHtml
                    color: textBridge ? textBridge.ink : "#242a26"
                    selectionColor: textBridge ? Qt.rgba(textBridge.accent.r, textBridge.accent.g, textBridge.accent.b, 0.28) : "#4435573f"
                    selectedTextColor: textBridge ? textBridge.ink : "#242a26"
                    font.family: textBridge ? textBridge.readingFont : "Noto Serif CJK SC"
                    font.bold: blockDelegate.headingLevel > 0
                    font.pixelSize: {
                        const base = blockDelegate.baseSize
                        if (blockDelegate.headingLevel === 1) return Math.round(base * 1.55)
                        if (blockDelegate.headingLevel === 2) return Math.round(base * 1.4)
                        if (blockDelegate.headingLevel === 3) return Math.round(base * 1.25)
                        if (blockDelegate.headingLevel > 0) return Math.round(base * 1.1)
                        return base
                    }

                    onLinkActivated: function(link) {
                        root.hoveredVocabVisible = false
                        root.hidePopup()
                        if (textBridge) textBridge.activateLink(link, blockDelegate.blockIndex)
                    }

                    onLinkHovered: function(link) {
                        if (link && link.indexOf("vocab://") === 0 && textBridge) {
                            const id = decodeURIComponent(link.substring(8))
                            const info = textBridge.vocabInfo(id)
                            const defText = (info && info.definition) ? String(info.definition).trim() : ""
                            if (defText.length > 0) {
                                const rStart = editor.positionToRectangle(Math.max(0, Math.min(info.start, editor.length)))
                                const rEnd = editor.positionToRectangle(Math.max(0, Math.min(info.end, editor.length)))
                                const pStart = editor.mapToItem(root, rStart.x, rStart.y + rStart.height)
                                const sameLine = Math.abs(rStart.y - rEnd.y) < 4
                                const spanW = sameLine ? Math.max(0, rEnd.x - rStart.x) : Math.max(0, editor.width - rStart.x)
                                root.hoveredVocabAnchorX = pStart.x
                                root.hoveredVocabAnchorY = pStart.y
                                root.hoveredVocabSpanWidth = spanW
                                root.hoveredVocabText = defText
                                root.hoveredVocabVisible = true
                                return
                            }
                        }
                        root.hoveredVocabVisible = false
                    }

                    Keys.onPressed: function(event) {
                        if (root.handleScrollArrow(event)) return
                        if (event.key === Qt.Key_PageDown) {
                            root.scrollByPage(1)
                            event.accepted = true
                        } else if (event.key === Qt.Key_PageUp) {
                            root.scrollByPage(-1)
                            event.accepted = true
                        } else if (event.key === Qt.Key_Home) {
                            scrollMotion.cancel()
                            root.hidePopup()
                            listView.positionViewAtBeginning()
                            root.reportTopBlock()
                            event.accepted = true
                        } else if (event.key === Qt.Key_End) {
                            scrollMotion.cancel()
                            root.hidePopup()
                            listView.positionViewAtEnd()
                            root.reportTopBlock()
                            event.accepted = true
                        } else if (event.key === Qt.Key_Escape && root.popupVisible) {
                            root.clearSelectionAndHide()
                            event.accepted = true
                        }
                    }

                    onSelectionStartChanged: if (!root.crossSelDragging && !root.crossSelActive) selPopupTimer.restart()
                    onSelectionEndChanged: if (!root.crossSelDragging && !root.crossSelActive) selPopupTimer.restart()

                    Component.onCompleted: {
                        if (root.crossSelActive) root.applyCrossSelToEditor(blockDelegate.blockIndex, editor)
                    }

                    MouseArea {
                        id: crossSelMouse
                        anchors.fill: parent
                        acceptedButtons: Qt.LeftButton
                        hoverEnabled: false
                        preventStealing: true
                        cursorShape: Qt.IBeamCursor

                        onPressed: mouse => {
                            if (editor.linkAt(mouse.x, mouse.y).length > 0) {
                                mouse.accepted = false
                                return
                            }
                            if (root.crossSelActive) root.clearCrossSelection()
                            else if (editor.selectionStart !== editor.selectionEnd) editor.deselect()
                            root.hidePopup()
                            root.selAnchorBlock = blockDelegate.blockIndex
                            root.selAnchorPos = editor.positionAt(mouse.x, mouse.y)
                            root.selFocusBlock = root.selAnchorBlock
                            root.selFocusPos = root.selAnchorPos
                            root.crossSelDragging = true
                            editor.forceActiveFocus()
                        }

                        onPositionChanged: mouse => {
                            if (!root.crossSelDragging || !(mouse.buttons & Qt.LeftButton)) return
                            const listPt = mapToItem(listView, mouse.x, mouse.y)
                            if (listPt.y < 32 && listView.contentY > 0) {
                                listView.contentY = Math.max(0, listView.contentY - 12)
                            } else if (listPt.y > listView.height - 32 && listView.contentY < Math.max(0, listView.contentHeight - listView.height)) {
                                listView.contentY = Math.min(Math.max(0, listView.contentHeight - listView.height), listView.contentY + 12)
                            }
                            const targetDel = root.findDelegateAtListY(listPt.y)
                            if (!targetDel || !targetDel.bodyEditor) return
                            const targetEd = targetDel.bodyEditor
                            const edPt = mapToItem(targetEd, mouse.x, mouse.y)
                            const clampedY = Math.max(0, Math.min(targetEd.height - 1, edPt.y))
                            const clampedX = Math.max(0, Math.min(targetEd.width, edPt.x))
                            root.selFocusBlock = targetDel.blockIndex
                            root.selFocusPos = targetEd.positionAt(clampedX, clampedY)
                            if (root.selFocusBlock !== root.selAnchorBlock) {
                                root.crossSelActive = true
                                root.updateAllVisibleSelections()
                            } else {
                                if (root.crossSelActive) {
                                    root.crossSelActive = false
                                    root.updateAllVisibleSelections()
                                }
                                const from = Math.min(root.selAnchorPos, root.selFocusPos)
                                const to = Math.max(root.selAnchorPos, root.selFocusPos)
                                if (from < to) editor.select(from, to)
                                else editor.deselect()
                            }
                        }

                        onDoubleClicked: mouse => {
                            if (editor.linkAt(mouse.x, mouse.y).length > 0) {
                                mouse.accepted = false
                                return
                            }
                            root.crossSelDragging = false
                            root.clearCrossSelection()
                            const pos = editor.positionAt(mouse.x, mouse.y)
                            editor.cursorPosition = pos
                            editor.selectWord()
                            if (editor.selectedText.length > 0 && editor.selectionStart !== editor.selectionEnd) {
                                root.showSelectionPopup(editor, blockDelegate.blockIndex, editor.selectionStart, editor.selectionEnd, editor.selectedText)
                            }
                        }

                        onReleased: {
                            if (!root.crossSelDragging) return
                            root.crossSelDragging = false
                            if (root.crossSelActive) {
                                root.showCrossSelectionPopup(editor)
                            } else if (editor.selectedText.length > 0 && editor.selectionStart !== editor.selectionEnd) {
                                root.showSelectionPopup(editor, blockDelegate.blockIndex, editor.selectionStart, editor.selectionEnd, editor.selectedText)
                            } else {
                                editor.deselect()
                                root.hidePopup()
                            }
                        }

                        onCanceled: {
                            root.crossSelDragging = false
                        }
                    }

                    Timer {
                        id: selPopupTimer
                        interval: 110
                        repeat: false
                        onTriggered: {
                            if (editor.selectedText.length > 0 && editor.selectionStart !== editor.selectionEnd) {
                                root.showSelectionPopup(
                                    editor,
                                    blockDelegate.blockIndex,
                                    editor.selectionStart,
                                    editor.selectionEnd,
                                    editor.selectedText
                                )
                            } else if (root.activeEditor === editor) {
                                root.hidePopup()
                            }
                        }
                    }
                }
            }

            MouseArea {
                anchors.fill: contentCol
                enabled: root.polishMode !== 0 && !blockDelegate.isBlank && !blockDelegate.headingLevel
                acceptedButtons: Qt.RightButton
                onClicked: mouse => {
                    root.hidePopup()
                    const p = mapToItem(root, mouse.x, mouse.y)
                    polishMenu.x = Math.max(0, Math.min(p.x, root.width - polishMenu.width))
                    polishMenu.y = Math.max(0, Math.min(p.y, root.height - polishMenu.height))
                    root.polishMenuBlock = blockDelegate.blockIndex
                    root.forceActiveFocus()
                }
            }
        }
    }

    TransientScrollIndicator { view: listView }

    MouseArea {
        anchors.fill: parent
        visible: root.polishMenuBlock >= 0
        z: 30
        acceptedButtons: Qt.LeftButton | Qt.RightButton
        onPressed: root.polishMenuBlock = -1
        Rectangle {
            id: polishMenu
            readonly property int itemHeight: 36
            property int dragFromIndex: -1
            property real dragY: 0
            property real dragGrabOffset: 0
            property bool dragActive: false
            property bool suppressClick: false
            width: 174
            height: root.polishMenuOrder.length * itemHeight + 4
            color: textBridge ? textBridge.surface : "#fffefb"
            border.color: textBridge ? textBridge.lineStrong : "#d3ccbd"
            Item {
                id: polishItems
                x: 1
                y: 1
                width: polishMenu.width - 2
                height: root.polishMenuOrder.length * polishMenu.itemHeight
                Repeater {
                    model: ["retry", "other", "compare"]
                    Rectangle {
                        required property string modelData
                        id: option
                        readonly property int orderIndex: root.polishMenuOrder.indexOf(option.modelData)
                        readonly property bool isDragged: polishMenu.dragActive && polishMenu.dragFromIndex === orderIndex
                        width: polishItems.width
                        height: polishMenu.itemHeight
                        y: isDragged
                            ? Math.max(0, Math.min(polishItems.height - height, polishMenu.dragY - polishMenu.dragGrabOffset))
                            : orderIndex * polishMenu.itemHeight
                        z: isDragged ? 10 : 1
                        color: (isDragged || menuMouse.containsMouse) && textBridge ? textBridge.surface2 : (isDragged ? "#efeae0" : "transparent")
                        border.color: isDragged && textBridge ? textBridge.lineStrong : "transparent"
                        border.width: isDragged ? 1 : 0
                        Behavior on y {
                            enabled: !option.isDragged
                            NumberAnimation { duration: 140; easing.type: Easing.OutCubic }
                        }
                        Text {
                            anchors.verticalCenter: parent.verticalCenter
                            x: 12
                            text: root.polishMenuLabels[option.modelData] || option.modelData
                            color: textBridge ? textBridge.ink : "#242a26"
                        }
                        MouseArea {
                            id: menuMouse
                            objectName: "polish-" + option.modelData
                            anchors.fill: parent
                            hoverEnabled: true
                            pressAndHoldInterval: 350
                            cursorShape: option.isDragged ? Qt.ClosedHandCursor : Qt.PointingHandCursor
                            onPressed: mouse => {
                                polishMenu.suppressClick = false
                                polishMenu.dragGrabOffset = mouse.y
                            }
                            onPressAndHold: mouse => {
                                polishMenu.dragFromIndex = option.orderIndex
                                polishMenu.dragY = option.mapToItem(polishItems, mouse.x, mouse.y).y
                                polishMenu.dragActive = true
                                polishMenu.suppressClick = true
                            }
                            onPositionChanged: mouse => {
                                if (!polishMenu.dragActive) return
                                const localY = option.mapToItem(polishItems, mouse.x, mouse.y).y
                                polishMenu.dragY = localY
                                const target = Math.max(0, Math.min(root.polishMenuOrder.length - 1, Math.floor(localY / polishMenu.itemHeight)))
                                if (target !== polishMenu.dragFromIndex) {
                                    const next = root.polishMenuOrder.slice()
                                    const moved = next.splice(polishMenu.dragFromIndex, 1)[0]
                                    next.splice(target, 0, moved)
                                    polishMenu.dragFromIndex = target
                                    root.polishMenuOrder = next
                                }
                            }
                            onReleased: {
                                if (polishMenu.dragActive) {
                                    polishMenu.dragActive = false
                                    polishMenu.dragFromIndex = -1
                                }
                            }
                            onCanceled: {
                                polishMenu.dragActive = false
                                polishMenu.dragFromIndex = -1
                                polishMenu.suppressClick = false
                            }
                            onClicked: {
                                if (polishMenu.suppressClick) {
                                    polishMenu.suppressClick = false
                                    return
                                }
                                const row = root.polishMenuBlock
                                root.polishMenuBlock = -1
                                if (textBridge && row >= 0) textBridge.polishAction(row, option.modelData)
                            }
                        }
                    }
                }
            }
        }
    }

    // Web-style sharp-cornered selection action popup (supports long-press horizontal drag reordering)
    Rectangle {
        id: selectionPopup
        visible: root.popupVisible
        property bool customizing: false
        x: Math.max(0, Math.min(root.popupX, root.width - width - 4))
        y: Math.max(0, Math.min(root.popupY, root.height - height - 4))
        z: 20
        width: customizing ? Math.min(264, root.width) : popupRow.totalWidth + 9 + (root.draftSelection ? 0 : 36)
        height: customizing ? 188 : popupRow.height + 9
        radius: 0
        color: textBridge ? textBridge.surface : "#fffefb"
        border.width: 1
        border.color: textBridge ? textBridge.lineStrong : "#d3ccbd"

        function buttonVisible(key) {
            if (!root.draftSelection && root.hiddenActions.includes(key)) return false
            if (key === "copy") return true
            if (key === "delUnderline") return root.popupHasUnderline
            return !root.draftSelection
        }

        function buttonWidth(key) {
            return key === "delUnderline" ? 64 : 52.5
        }

        function buttonIcon(key) {
            switch (key) {
                case "note": return "✎"
                case "vocab": return "词"
                case "underline": return "A"
                case "delUnderline": return "A"
                case "ask": return "?"
                case "translate": return "译"
                case "polish": return "润"
                case "copy": return "⧉"
                default: return ""
            }
        }

        function buttonLabel(key) {
            switch (key) {
                case "note": return "做笔记"
                case "vocab": return "释义"
                case "underline": return "画线"
                case "delUnderline": return "删除画线"
                case "ask": return "询问"
                case "translate": return "翻译"
                case "polish": return "润色"
                case "copy": return "复制"
                default: return ""
            }
        }

        function runAction(key) {
            const b = root.popupBlockIndex
            const eb = root.popupEndBlockIndex >= 0 ? root.popupEndBlockIndex : b
            const s = root.popupSelStart
            const e = root.popupSelEnd
            const ee = root.popupEndBlockIndex >= 0 ? root.popupEndSelEnd : e
            const t = root.popupSelectedText
            const isRange = eb !== b
            root.clearSelectionAndHide()
            if (!textBridge) return
            switch (key) {
                case "note":
                    if (isRange && typeof textBridge.requestAddNoteRange === "function")
                        textBridge.requestAddNoteRange(b, s, eb, ee, t)
                    else
                        textBridge.requestAddNote(b, s, e, t)
                    break
                case "vocab": textBridge.requestAddVocab(b, s, e, t); break
                case "underline":
                    if (isRange && typeof textBridge.addUnderlineRange === "function")
                        textBridge.addUnderlineRange(b, s, eb, ee, t)
                    else
                        textBridge.addUnderline(b, s, e, t)
                    break
                case "delUnderline":
                    if (isRange && typeof textBridge.removeUnderlineInRange === "function")
                        textBridge.removeUnderlineInRange(b, s, eb, ee)
                    else
                        textBridge.removeUnderlineInSelection(b, s, e)
                    break
                case "ask":
                case "translate":
                case "polish": textBridge.startAiAction(key, b, s, e, t); break
                case "copy": textBridge.copyText(t); break
            }
        }

        MouseArea {
            anchors.fill: parent
            onClicked: selectionPopup.customizing = false
        }
        Rectangle {
            objectName: "selection-customize"
            visible: !root.draftSelection && !selectionPopup.customizing
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            width: 38
            height: 50
            color: moreMouse.containsMouse && textBridge ? textBridge.surface2 : "transparent"
            Text { anchors.centerIn: parent; text: "•••"; color: (textBridge ? textBridge.ink : "#242a26"); font.pixelSize: 13 }
            MouseArea {
                id: moreMouse
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: selectionPopup.customizing = true
            }
        }
        Item {
            visible: selectionPopup.customizing
            anchors.fill: parent
            anchors.margins: 8
            Text {
                text: "显示按钮"
                color: (textBridge ? textBridge.ink : "#242a26")
                font.bold: true
                x: 6; y: 6
            }
            Repeater {
                model: ["全部显示", "完成"]
                Text {
                    required property int index
                    required property string modelData
                    objectName: index ? "selection-done" : "selection-restore"
                    text: modelData
                    x: parent.width - (index ? 48 : 126)
                    width: index ? 48 : 78
                    height: 32
                    font.pixelSize: 13
                    horizontalAlignment: Text.AlignHCenter
                    verticalAlignment: Text.AlignVCenter
                    color: (textBridge ? textBridge.accent : "#276c58")
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: {
                            if (parent.index) selectionPopup.customizing = false
                            else root.saveHiddenActions([])
                        }
                    }
                }
            }
            Repeater {
                model: root.selectionMenuOrder
                Rectangle {
                    required property int index
                    required property string modelData
                    id: choice
                    objectName: "toggle-" + modelData
                    readonly property bool checked: !root.hiddenActions.includes(modelData)
                    width: parent.width / 2
                    height: 35
                    x: (index % 2) * width
                    y: 32 + Math.floor(index / 2) * height
                    color: toggleMouse.containsMouse && textBridge ? textBridge.surface2 : "transparent"
                    Text {
                        x: 7; anchors.verticalCenter: parent.verticalCenter
                        text: choice.checked ? "☑" : "☐"
                        color: choice.checked ? (textBridge ? textBridge.accent : "#276c58") : (textBridge ? textBridge.ink : "#242a26")
                        font.pixelSize: 18
                    }
                    Text {
                        x: 32; anchors.verticalCenter: parent.verticalCenter
                        text: selectionPopup.buttonLabel(choice.modelData)
                        color: (textBridge ? textBridge.ink : "#242a26")
                        font.pixelSize: 13
                    }
                    MouseArea {
                        id: toggleMouse
                        anchors.fill: parent
                        hoverEnabled: true
                        cursorShape: Qt.PointingHandCursor
                        onClicked: root.saveHiddenActions(choice.checked
                            ? root.hiddenActions.concat([choice.modelData])
                            : root.hiddenActions.filter(k => k !== choice.modelData))
                    }
                }
            }
        }
        Item {
            id: popupRow
            visible: !selectionPopup.customizing
            readonly property real spacing: 1.5
            property string dragKey: ""
            property var originalOrder: []
            function finishDrag(commit) {
                if (!dragActive) return
                dragActive = false
                dragKey = ""
                if (commit) {
                    menuSettings.setValue("order", root.selectionMenuOrder.join(","))
                    menuSettings.sync()
                } else {
                    root.selectionMenuOrder = originalOrder
                }
            }
            property real dragX: 0
            property real dragGrabOffset: 0
            property bool dragActive: false
            property bool suppressClick: false
            readonly property var visibleKeys: {
                const list = []
                for (let i = 0; i < root.selectionMenuOrder.length; ++i) {
                    const k = root.selectionMenuOrder[i]
                    if (selectionPopup.buttonVisible(k)) list.push(k)
                }
                return list
            }
            readonly property real totalWidth: {
                let w = 0
                for (let i = 0; i < visibleKeys.length; ++i) {
                    if (i > 0) w += spacing
                    w += selectionPopup.buttonWidth(visibleKeys[i])
                }
                return w
            }
            function slotX(key) {
                let pos = 0
                for (let i = 0; i < visibleKeys.length; ++i) {
                    if (visibleKeys[i] === key) return pos
                    pos += selectionPopup.buttonWidth(visibleKeys[i]) + spacing
                }
                return 0
            }
            function targetVisibleKey(centerX) {
                let pos = 0
                for (let i = 0; i < visibleKeys.length; ++i) {
                    const k = visibleKeys[i]
                    const w = selectionPopup.buttonWidth(k)
                    if (centerX < pos + w + spacing * 0.5) return k
                    pos += w + spacing
                }
                return visibleKeys.length ? visibleKeys[visibleKeys.length - 1] : ""
            }
            x: 4.5
            anchors.verticalCenter: parent.verticalCenter
            width: totalWidth
            height: 50

            Repeater {
                model: root.selectionKeys
                Rectangle {
                    required property string modelData
                    id: actionBtn
                    objectName: modelData === "copy" ? "draftCopy" : ("selection-" + modelData)
                    readonly property bool isDragged: popupRow.dragActive && popupRow.dragKey === modelData
                    visible: selectionPopup.buttonVisible(modelData)
                    width: selectionPopup.buttonWidth(modelData)
                    height: 50
                    x: isDragged
                        ? Math.max(0, Math.min(popupRow.totalWidth - width, popupRow.dragX - popupRow.dragGrabOffset))
                        : popupRow.slotX(modelData)
                    z: isDragged ? 10 : 1
                    radius: 0
                    color: (isDragged || btnMouse.containsMouse) && textBridge ? textBridge.surface2 : (isDragged ? "#efeae0" : "transparent")
                    y: isDragged ? (selectionPopup.y >= 10 ? -6 : 4) : 0
                    scale: isDragged ? 1.08 : 1
                    border.color: isDragged && textBridge ? textBridge.accent : "transparent"
                    border.width: isDragged ? 1 : 0
                    Behavior on x {
                        enabled: popupRow.dragActive && !actionBtn.isDragged
                        NumberAnimation { duration: 140; easing.type: Easing.OutCubic }
                    }
                    Text {
                        anchors.horizontalCenter: parent.horizontalCenter
                        y: 6
                        height: 19.5
                        text: selectionPopup.buttonIcon(actionBtn.modelData)
                        font.pixelSize: actionBtn.modelData === "vocab" ? 17 : 19
                        font.underline: actionBtn.modelData === "underline" || actionBtn.modelData === "delUnderline"
                        font.strikeout: actionBtn.modelData === "delUnderline"
                        color: textBridge ? textBridge.ink : "#242a26"
                    }
                    Text {
                        anchors.horizontalCenter: parent.horizontalCenter
                        y: 27.75
                        text: selectionPopup.buttonLabel(actionBtn.modelData)
                        font.pixelSize: 12
                        color: textBridge ? textBridge.ink : "#242a26"
                    }
                    MouseArea {
                        id: btnMouse
                        preventStealing: true
                        anchors.fill: parent
                        hoverEnabled: true
                        pressAndHoldInterval: 350
                        cursorShape: actionBtn.isDragged ? Qt.ClosedHandCursor : Qt.PointingHandCursor
                        onPressed: mouse => {
                            popupRow.suppressClick = false
                            popupRow.dragGrabOffset = mouse.x
                        }
                        onPressAndHold: mouse => {
                            if (popupRow.visibleKeys.length < 2) return
                            popupRow.originalOrder = root.selectionMenuOrder.slice()
                            popupRow.dragKey = actionBtn.modelData
                            popupRow.dragX = actionBtn.mapToItem(popupRow, mouse.x, mouse.y).x
                            popupRow.dragActive = true
                            popupRow.suppressClick = true
                        }
                        onPositionChanged: mouse => {
                            if (!popupRow.dragActive || popupRow.dragKey !== actionBtn.modelData) return
                            const localX = actionBtn.mapToItem(popupRow, mouse.x, mouse.y).x
                            popupRow.dragX = localX
                            const centerX = (localX - popupRow.dragGrabOffset) + actionBtn.width * 0.5
                            const targetKey = popupRow.targetVisibleKey(centerX)
                            if (targetKey && targetKey !== actionBtn.modelData) {
                                const next = root.selectionMenuOrder.slice()
                                const fromIdx = next.indexOf(actionBtn.modelData)
                                const toIdx = next.indexOf(targetKey)
                                if (fromIdx >= 0 && toIdx >= 0 && fromIdx !== toIdx) {
                                    const moved = next.splice(fromIdx, 1)[0]
                                    next.splice(toIdx, 0, moved)
                                    root.selectionMenuOrder = next
                                }
                            }
                        }
                        onReleased: popupRow.finishDrag(true)
                        onCanceled: popupRow.finishDrag(false)
                        onClicked: {
                            if (popupRow.suppressClick) {
                                popupRow.suppressClick = false
                                return
                            }
                            selectionPopup.runAction(actionBtn.modelData)
                        }
                    }
                }
            }
        }
    }

    // Loading / empty state overlay
    Rectangle {
        visible: textBridge ? (textBridge.loading || textBridge.statusText.length > 0) : false
        anchors.fill: parent
        color: textBridge ? textBridge.bg : "#f8f6ef"
        z: 10

        Text {
            anchors.centerIn: parent
            text: textBridge ? textBridge.statusText : ""
            font.pixelSize: 15
            color: textBridge ? textBridge.ink2 : "#6f6a5e"
        }
    }

    Keys.onPressed: function(event) {
        if (root.handleScrollArrow(event)) return
        if ((event.modifiers & Qt.ControlModifier) && event.key === Qt.Key_0) {
            scrollMotion.cancel()
            root.resetWheelZoom()
            if (textBridge) textBridge.resetFontSize()
            event.accepted = true
        } else if ((event.modifiers & Qt.ControlModifier) && (event.key === Qt.Key_Plus || event.key === Qt.Key_Equal)) {
            scrollMotion.cancel()
            root.resetWheelZoom()
            if (textBridge) textBridge.adjustFontSize(2)
            event.accepted = true
        } else if ((event.modifiers & Qt.ControlModifier) && event.key === Qt.Key_Minus) {
            scrollMotion.cancel()
            root.resetWheelZoom()
            if (textBridge) textBridge.adjustFontSize(-2)
            event.accepted = true
        } else if (event.key === Qt.Key_PageDown) {
            root.scrollByPage(1)
            event.accepted = true
        } else if (event.key === Qt.Key_PageUp) {
            root.scrollByPage(-1)
            event.accepted = true
        } else if (event.key === Qt.Key_Space) {
            root.scrollByPage((event.modifiers & Qt.ShiftModifier) ? -1 : 1)
            event.accepted = true
        } else if (event.key === Qt.Key_Home) {
            scrollMotion.cancel()
            root.hidePopup()
            listView.positionViewAtBeginning()
            root.reportTopBlock()
            event.accepted = true
        } else if (event.key === Qt.Key_End) {
            scrollMotion.cancel()
            root.hidePopup()
            listView.positionViewAtEnd()
            root.reportTopBlock()
            event.accepted = true
        } else if (event.key === Qt.Key_Escape && root.popupVisible) {
            root.polishMenuBlock = -1
            root.clearSelectionAndHide()
            event.accepted = true
        }
    }

    Rectangle {
        id: vocabPreviewCard
        visible: root.hoveredVocabVisible && vocabPreviewDef.text.length > 0
        z: 95
        readonly property real maxW: Math.max(160, root.width - x - 12)
        width: Math.min(maxW, Math.max(root.hoveredVocabSpanWidth, Math.min(460, Math.max(240, vocabPreviewDef.implicitWidth + 30))))
        height: vocabPreviewDef.implicitHeight + 20
        x: Math.max(8, Math.min(Math.round(root.hoveredVocabAnchorX), root.width - 180))
        y: Math.max(8, Math.min(Math.round(root.hoveredVocabAnchorY + 2), root.height - height - 8))
        radius: 0
        color: textBridge ? textBridge.surface : "#fffefb"
        border.width: 1
        border.color: textBridge ? textBridge.lineStrong : "#d3ccbd"

        Rectangle {
            width: 3
            anchors.left: parent.left
            anchors.top: parent.top
            anchors.bottom: parent.bottom
            color: textBridge ? textBridge.accent : "#35573f"
        }

        Text {
            id: vocabPreviewDef
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            anchors.leftMargin: 14
            anchors.rightMargin: 12
            text: root.hoveredVocabText.trim()
            wrapMode: Text.WordWrap
            maximumLineCount: 8
            elide: Text.ElideRight
            renderType: Text.NativeRendering
            font.family: textBridge ? textBridge.readingFont : "Noto Serif CJK SC"
            font.pixelSize: 15
            lineHeight: 1.5
            color: textBridge ? textBridge.ink : "#242a26"
        }
    }

    Timer {
        id: reportTimer
        interval: 80
        repeat: false
        onTriggered: root.reportTopBlock()
    }

    Connections {
        target: textBridge

        function onScrollToBlockRequested(blockIndex) {
            scrollMotion.cancel()
            root.hidePopup()
            if (blockIndex >= 0 && blockIndex < listView.count) {
                listView.positionViewAtIndex(blockIndex, ListView.Beginning)
                root.scheduleViewport()
            }
        }

        function onDocumentReset() {
            root.hoveredVocabVisible = false
            root.resetViewport()
            scrollMotion.cancel()
            root.clearSelectionAndHide()
            root.resetWheelZoom()
        }
    }
}
