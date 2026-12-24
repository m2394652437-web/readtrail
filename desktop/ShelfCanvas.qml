import QtQuick

Rectangle {
    id: root
    color: bridge ? bridge.bg : "#f8f6ef"
    clip: true

    // --- Responsive grid metrics (matches web & native shelf, 106:145 cover ratio) ---
    readonly property real zoom: bridge ? bridge.zoom : 1.0
    readonly property real viewWidth: Math.max(200, width)
    readonly property real gridPadding: Math.max(15, Math.min(45, viewWidth * 0.04))
    readonly property real usableWidth: Math.max(120, Math.min(1510, viewWidth - 2 * gridPadding) - 22)
    readonly property real gridGap: Math.max(15, Math.min(37.5, viewWidth * 0.028)) * Math.sqrt(zoom)
    readonly property real minColWidth: Math.max(105, Math.min(142, viewWidth * 0.115)) * zoom
    readonly property int columns: Math.max(1, Math.floor((usableWidth + gridGap) / (minColWidth + gridGap)))
    readonly property real trackWidth: (usableWidth - gridGap * (columns - 1)) / columns
    readonly property real cardWidth: Math.min(164 * zoom, trackWidth)
    readonly property real coverHeight: cardWidth * 145.0 / 106.0
    readonly property real titleGap: Math.round(12 * Math.max(0.85, Math.min(1.25, zoom)))
    readonly property real titleHeight: titleFontSize * 3 + 18
    readonly property int titleFontSize: Math.round(14 * Math.max(0.88, Math.min(1.2, zoom)))
    readonly property real cardHeight: coverHeight + titleGap + titleHeight
    readonly property real rowGap: Math.round(22 * Math.sqrt(zoom))
    readonly property real rowHeight: cardHeight + rowGap
    readonly property real gridTop: 42
    readonly property real gridInset: (viewWidth - usableWidth) / 2

    readonly property int tileCount: tileModel.count
    readonly property int totalRows: tileCount > 0 ? Math.ceil(tileCount / columns) : 0
    readonly property real totalContentHeight: Math.max(height, gridTop + totalRows * rowHeight + 24)
    readonly property real maxScrollY: Math.max(0, totalContentHeight - height)

    // --- Reactive caches for covers & folder piles ---
    property var coverUrlMap: ({})
    property int coverRev: 0
    property var pileMap: ({})
    property int pileRev: 0

    // --- State for FLIP, folder transitions, hover, and drag ---
    property string lastFolderId: "__uninitialized__"
    property bool flipEnabled: false
    property bool resizing: false
    property string hoveredKey: ""

    property bool openingAnimActive: false
    readonly property int spreadDuration: 320
    readonly property int gatherDuration: 240
    // Keep translation responsive while scale and tilt settle gently at both ends.
    function settle(t) { return t * t * (3 - 2 * t) }
    function stagger(index) { return Math.min(index, 8) * 12 }
    property real openSourceX: 0
    property real openSourceY: 0
    property real openSourceW: 120
    property real openSourceH: 164
    property int openPileCount: 0
    property int openLean: 0
    property int firstSpreadIndex: 0

    property bool closingAnimActive: false

    // --- Drag state ---
    property bool pressActive: false
    property real pressX: 0
    property real pressY: 0
    property string pressKey: ""
    property int pressIndex: -1
    property real pressOffsetX: 0
    property real pressOffsetY: 0

    property bool dragging: false
    property string dragKey: ""
    property int dragIndex: -1
    property string dragTitle: ""
    property bool dragFolder: false
    property string dragId: ""
    property int dragLean: 0
    property string dragCoverUrl: ""
    property real dragX: 0
    property real dragY: 0
    property real dragOffsetX: 0
    property real dragOffsetY: 0

    property string dropKind: "" // "", "into", "insert"
    property string dropTargetKey: ""
    property string dropTargetId: ""
    property int dropInsertIndex: -1
    property real dropLineX: 0
    property real dropLineTop: 0
    property real dropLineBottom: 0

    // Pending move-to-folder animation targets (key -> targetFolderKey)
    property var pendingMoveTargets: ({})
    property string draggedMovedKey: ""
    // Keep the real card hidden while its settle/fly-into-folder ghost is in flight.
    property string settlingKey: ""

    // Hold the reorder preview briefly after drop until the server syncs the new order.
    property int committedDragIndex: -1
    property int committedTargetSlot: -1
    readonly property bool reorderPreviewActive:
        (root.dragging && root.dropKind === "insert" && root.dropInsertIndex >= 0 && root.dragIndex >= 0) ||
        (root.committedDragIndex >= 0 && root.committedTargetSlot >= 0)

    function previewGridIndex(idx) {
        let fromIdx = -1
        let targetSlot = -1
        if (root.dragging && root.dropKind === "insert" && root.dropInsertIndex >= 0 && root.dragIndex >= 0) {
            fromIdx = root.dragIndex
            targetSlot = root.dropInsertIndex > root.dragIndex ? root.dropInsertIndex - 1 : root.dropInsertIndex
        } else if (root.committedDragIndex >= 0 && root.committedTargetSlot >= 0) {
            fromIdx = root.committedDragIndex
            targetSlot = root.committedTargetSlot
        } else {
            return idx
        }
        if (idx === fromIdx) return targetSlot
        if (fromIdx < targetSlot) {
            if (idx > fromIdx && idx <= targetSlot) return idx - 1
        } else if (fromIdx > targetSlot) {
            if (idx >= targetSlot && idx < fromIdx) return idx + 1
        }
        return idx
    }

    // --- Benchmark timing ---
    property double benchStartMs: 0
    property bool benchReportedInteractive: false

    function gridX(idx) {
        var col = idx % columns
        return gridInset + col * (trackWidth + gridGap) + (trackWidth - cardWidth) / 2
    }

    function gridY(idx) {
        var row = Math.floor(idx / columns)
        return gridTop + row * rowHeight
    }

    function clampScroll(y) {
        return Math.max(0, Math.min(maxScrollY, y))
    }

    // Cached cover replies can arrive in a burst while the pile is expanding.
    // Publish all URLs together before the next frame.
    function refreshCovers() {
        root.coverRev += 1
    }

    function resolveCoverUrl(bookId, fallbackUrl) {
        var _r = root.coverRev
        if (!bookId) return ""
        if (root.coverUrlMap[bookId]) return root.coverUrlMap[bookId]
        return fallbackUrl || ""
    }

    function resolvePile(tileKey) {
        var _r = root.pileRev
        return root.pileMap[tileKey] || []
    }

    // Reordering moves cards without recreating delegates. Grid order can
    // therefore differ from the order in which ListModel stores its rows.
    property var modelRows: []

    function gridRange(top, bottom) {
        const firstRow = Math.max(0, Math.floor((top - gridTop) / rowHeight) - 1)
        const endRow = Math.floor((bottom - gridTop) / rowHeight) + 1
        return { first: firstRow * columns, end: Math.min(modelRows.length, endRow * columns) }
    }

    // Only invalidate delegate visibility when a card edge crosses the buffer.
    function bufferStart(y) {
        return Math.max(0, Math.ceil((y - rowHeight - cardHeight - gridTop) / rowHeight))
    }
    function bufferEnd(y) {
        return Math.floor((y + height + rowHeight - gridTop) / rowHeight) + 1
    }
    readonly property int firstBufferedRow: bufferStart(flickable.contentY)
    readonly property int bufferEndRow: bufferEnd(flickable.contentY)

    // Only the previous and current windows need updates. Keep actual cards
    // because a sort changes the mapping between grid slots and model rows.
    property var bufferedCards: []
    function updateBufferedCards() {
        if (!modelRows.length) return
        const first = firstBufferedRow * columns
        const end = Math.min(bufferEndRow * columns, modelRows.length)
        const next = []
        for (const card of bufferedCards) {
            if (card && (card.itemGridIndex < first || card.itemGridIndex >= end))
                card.inBuffer = false
        }
        for (let slot = first; slot < end; ++slot) {
            const card = tileRepeater.itemAt(modelRows[slot])
            if (!card) continue
            card.inBuffer = true
            next.push(card)
        }
        bufferedCards = next
    }
    onFirstBufferedRowChanged: updateBufferedCards()
    onBufferEndRowChanged: updateBufferedCards()
    onColumnsChanged: updateBufferedCards()
    onModelRowsChanged: {
        if (modelRows.length) updateBufferedCards()
        else if (!tileModel.count) bufferedCards = []
    }

    property int requestedFirst: -1
    property int requestedEnd: -1

    function requestVisibleCovers(scrollOnly = false) {
        if (!bridge) return
        // contentYChanged may run before the delegate visibility bindings update.
        const y = flickable.contentY
        const first = bufferStart(y) * columns
        const end = Math.min(modelRows.length, bufferEnd(y) * columns)
        // Model and layout changes still refresh the same slots unconditionally.
        if (scrollOnly && first === requestedFirst && end === requestedEnd) return
        requestedFirst = first
        requestedEnd = end
        for (let slot = first; slot < end; ++slot) {
            const item = tileModel.get(modelRows[slot])
            if (item.folder) {
                var pile = root.pileMap[item.tileKey] || []
                const layers = Math.min(pile.length, root.pilePreviewLimit)
                for (let i = layers - 1; i >= 0; --i) {
                    const j = pile.length - 1 - root.previewLayer(i, pile.length)
                    var pid = pile[j].id
                    if (pid && !resolveCoverUrl(pid, pile[j].url)) {
                        bridge.requestCover(pid)
                    }
                }
            } else {
                if (item.tileId && !resolveCoverUrl(item.tileId, item.coverUrl)) {
                    bridge.requestCover(item.tileId)
                }
            }
        }
    }

    function syncTilesFromBridge() {
        if (!bridge) return
        modelRows = []
        const rows = []
        var src = bridge.tiles
        var folderChanged = (bridge.folderId !== root.lastFolderId)
        root.lastFolderId = bridge.folderId

        // Rebuild pileMap for current tiles
        var nextPiles = {}
        for (var p = 0; p < src.length; ++p) {
            var pt = src[p]
            if (pt.folder) {
                nextPiles[pt.key] = pt.pileCovers || []
            }
            if (pt.coverUrl && !pt.folder) {
                root.coverUrlMap[pt.id] = pt.coverUrl
            }
            if (pt.folder && pt.pileCovers) {
                for (var k = 0; k < pt.pileCovers.length; ++k) {
                    if (pt.pileCovers[k].url) {
                        root.coverUrlMap[pt.pileCovers[k].id] = pt.pileCovers[k].url
                    }
                }
            }
        }
        root.pileMap = nextPiles
        root.pileRev += 1

        if (folderChanged) {
            scrollAnim.stop()
            gatherOverlayModel.clear()
            returnGatherTimer.stop()
            reorderCommitTimer.stop()
            settleRevealTimer.stop()
            root.committedDragIndex = -1
            root.committedTargetSlot = -1
            root.settlingKey = ""
            root.pendingMoveTargets = ({})
            root.draggedMovedKey = ""
            root.flipEnabled = false
            root.hoveredKey = ""
            cancelDrag()
            tileModel.clear()
            const batch = []
            for (var i = 0; i < src.length; ++i) {
                rows.push(i)
                var t = src[i]
                batch.push({
                    tileKey: t.key,
                    tileId: t.id,
                    title: t.title,
                    subtitle: t.subtitle || "",
                    progress: t.progress || 0,
                    folder: !!t.folder,
                    parentPile: !!t.parentPile,
                    selected: !!t.selected,
                    coverUrl: t.coverUrl || "",
                    lean: t.lean || 0,
                    animateMove: false,
                    gridIndex: i,
                    homeFolderKey: t.homeFolderKey || "",
                    spawnAnim: false,
                    spawnDx: 0,
                    spawnDy: 0,
                    catchPulse: false
                })
            }
            if (batch.length) tileModel.append(batch)
            modelRows = rows
            flickable.contentY = clampScroll(flickable.contentY)
            requestVisibleCovers()
            return
        }

        // Same folder: diff in place so existing delegates survive and FLIP smoothly
        reorderCommitTimer.stop()
        root.committedDragIndex = -1
        root.committedTargetSlot = -1
        root.flipEnabled = !root.openingAnimActive && !root.closingAnimActive && !root.resizing
        var byKey = {}
        for (var s = 0; s < src.length; ++s) {
            byKey[src[s].key] = { data: src[s], idx: s }
        }

        // Only folders can be the origin of a new search result.
        var oldPosByKey = {}
        var cy = flickable.contentY
        for (var o = 0; o < tileModel.count; ++o) {
            var oi = tileModel.get(o)
            if (!oi.folder) continue
            oldPosByKey[oi.tileKey] = { x: gridX(oi.gridIndex), y: gridY(oi.gridIndex) }
        }

        // Remove vanished items; fly books back into their home folder pile when returning from recent/search,
        // or into the target folder pile when moved via menu, batch move, or drag-and-drop.
        var returningCount = 0
        var catchFolders = {}
        const pendingMoves = root.pendingMoveTargets || {}
        const skipKey = root.draggedMovedKey
        root.pendingMoveTargets = ({})
        root.draggedMovedKey = ""
        if (root.flipEnabled && skipKey === "") {
            gatherOverlayModel.clear()
            returnGatherTimer.stop()
        }
        // Remove consecutive filtered rows together to avoid repeated model notifications.
        let removeEnd = tileModel.count
        for (var r = tileModel.count - 1; r >= 0; --r) {
            var oldItem = tileModel.get(r)
            var rk = oldItem.tileKey
            if (!byKey[rk]) {
                const moveTarget = pendingMoves[rk] || ""
                const destKey = moveTarget && byKey[moveTarget]
                    ? moveTarget
                    : (!oldItem.folder && oldItem.homeFolderKey && byKey[oldItem.homeFolderKey] ? oldItem.homeFolderKey : "")
                if (root.flipEnabled && destKey !== "" && rk !== skipKey) {
                    var startX = gridX(oldItem.gridIndex)
                    var startY = gridY(oldItem.gridIndex) - cy
                    if (startY + coverHeight >= 0 && startY <= height) {
                        var dest = byKey[destKey]
                        var destX = gridX(dest.idx) + cardWidth * 0.11
                        var destY = gridY(dest.idx) + coverHeight * 0.08
                        catchFolders[destKey] = true
                        gatherOverlayModel.append({
                            startX: startX,
                            startY: startY,
                            startW: cardWidth,
                            startH: coverHeight,
                            endX: destX,
                            endContentY: destY,
                            endW: cardWidth * 0.74,
                            endTilt: dest.data.lean || 0,
                            coverUrl: resolveCoverUrl(oldItem.tileId, oldItem.coverUrl) || "",
                            itemTitle: oldItem.title || "",
                            delayMs: 0,
                            flyDuration: 260,
                            zOrder: 100 + returningCount
                        })
                        returningCount += 1
                    }
                }
            } else {
                if (removeEnd > r + 1) tileModel.remove(r + 1, removeEnd - r - 1)
                removeEnd = r
            }
        }
        if (removeEnd > 0) tileModel.remove(0, removeEnd)
        if (returningCount > 0) returnGatherTimer.restart()

        // Use the final scroll bounds. The model can temporarily shrink to zero
        // while switching from folders to search results.
        const finalHeight = gridTop + Math.ceil(src.length / columns) * rowHeight + 24
        const finalY = Math.max(0, Math.min(flickable.contentY, finalHeight - height))
        const flightFirst = bufferStart(finalY) * columns
        const flightEnd = bufferEnd(finalY) * columns
        const oldFirst = bufferStart(cy) * columns
        const oldEnd = bufferEnd(cy) * columns
        // Update existing items in place
        var seen = {}
        for (var u = 0; u < tileModel.count; ++u) {
            const current = tileModel.get(u)
            var uk = current.tileKey
            var entry = byKey[uk]
            if (entry) {
                rows[entry.idx] = u
                seen[uk] = true
                var d = entry.data
                const previous = current.gridIndex
                if (previous !== entry.idx) {
                    // Avoid loading unrelated cards as they cross the viewport mid-sort.
                    const moving = (previous >= oldFirst && previous < oldEnd) ||
                                   (entry.idx >= flightFirst && entry.idx < flightEnd)
                    tileModel.setProperty(u, "animateMove", moving)
                    tileModel.setProperty(u, "gridIndex", entry.idx)
                }
                if (current.title !== d.title) tileModel.setProperty(u, "title", d.title)
                if (current.subtitle !== (d.subtitle || "")) tileModel.setProperty(u, "subtitle", d.subtitle || "")
                if (current.progress !== (d.progress || 0)) tileModel.setProperty(u, "progress", d.progress || 0)
                if (current.parentPile !== !!d.parentPile) tileModel.setProperty(u, "parentPile", !!d.parentPile)
                if (current.selected !== !!d.selected) tileModel.setProperty(u, "selected", !!d.selected)
                if (current.coverUrl !== (d.coverUrl || "")) tileModel.setProperty(u, "coverUrl", d.coverUrl || "")
                if (current.lean !== (d.lean || 0)) tileModel.setProperty(u, "lean", d.lean || 0)
                if (current.homeFolderKey !== (d.homeFolderKey || "")) tileModel.setProperty(u, "homeFolderKey", d.homeFolderKey || "")
                if (current.spawnAnim) tileModel.setProperty(u, "spawnAnim", false)
                if (current.catchPulse) tileModel.setProperty(u, "catchPulse", false)
                if (catchFolders[uk] && root.flipEnabled) {
                    const card = tileRepeater.itemAt(u)
                    if (card && typeof card.triggerCatchPulse === "function")
                        card.triggerCatchPulse()
                }
            }
        }

        // Append newly added items; fly books out from their home folder pile when entering recent/search
        const additions = []
        for (var a = 0; a < src.length; ++a) {
            var nt = src[a]
            if (!seen[nt.key]) {
                var hKey = nt.homeFolderKey || ""
                var hasOrigin = root.flipEnabled && a >= flightFirst && a < flightEnd &&
                    !nt.folder && hKey !== "" && !!oldPosByKey[hKey]
                var sDx = hasOrigin ? (oldPosByKey[hKey].x - gridX(a)) : 0
                var sDy = hasOrigin ? (oldPosByKey[hKey].y - gridY(a)) : 0
                rows[a] = tileModel.count + additions.length
                additions.push({
                    tileKey: nt.key,
                    tileId: nt.id,
                    title: nt.title,
                    subtitle: nt.subtitle || "",
                    progress: nt.progress || 0,
                    folder: !!nt.folder,
                    parentPile: !!nt.parentPile,
                    selected: !!nt.selected,
                    coverUrl: nt.coverUrl || "",
                    lean: nt.lean || 0,
                    animateMove: false,
                    gridIndex: a,
                    homeFolderKey: hKey,
                    spawnAnim: hasOrigin,
                    spawnDx: sDx,
                    spawnDy: sDy,
                    catchPulse: !!catchFolders[nt.key]
                })
            }
        }

        if (additions.length) tileModel.append(additions)
        modelRows = rows
        flickable.contentY = clampScroll(flickable.contentY)
        requestVisibleCovers()
    }

    function captureVisibleItems(excludedKey) {
        var result = []
        var cy = flickable.contentY
        const range = gridRange(cy, cy + height)
        for (let slot = range.first; slot < range.end; ++slot) {
            const i = modelRows[slot]
            var it = tileModel.get(i)
            if (it.parentPile || it.tileKey === excludedKey) continue
            var gx = gridX(it.gridIndex)
            var gy = gridY(it.gridIndex) - cy
            if (gy + coverHeight < 0 || gy > height) continue
            var repId = it.tileId
            var repUrl = resolveCoverUrl(it.tileId, it.coverUrl)
            if (it.folder) {
                var pile = root.pileMap[it.tileKey] || []
                repId = pile.length > 0 ? pile[0].id : ""
                repUrl = repId ? resolveCoverUrl(repId, pile[0].url) : ""
            }
            result.push({
                gridIndex: it.gridIndex,
                key: it.tileKey,
                id: repId,
                title: it.title,
                folder: it.folder,
                coverUrl: repUrl,
                x: gx,
                y: gy,
                width: cardWidth,
                height: coverHeight
            })
        }
        return result
    }

    function gatherIntoPile(targetKey, leavingItems) {
        gatherOverlayModel.clear()
        if (!leavingItems.length) return 20
        // Keep the destination in content coordinates so it follows scrolling.
        var targetX = root.width / 2 - root.cardWidth / 2
        var targetContentY = root.gridTop + flickable.contentY
        var targetLean = 0
        var targetPileCount = 1
        for (var i = 0; i < tileModel.count; ++i) {
            var t = tileModel.get(i)
            if (t.tileKey === targetKey) {
                targetX = root.gridX(t.gridIndex)
                targetContentY = root.gridY(t.gridIndex)
                targetLean = t.lean
                var p = root.pileMap[targetKey] || []
                targetPileCount = Math.max(1, p.length)
                break
            }
        }

        const flights = []
        var count = leavingItems.length
        for (var j = 0; j < count; ++j) {
            var item = leavingItems[j]
            var tilt = 0
            if (j < targetPileCount) {
                var spread = targetPileCount <= 1 ? 0 : (1.0 - 2.0 * j / (targetPileCount - 1))
                tilt = targetLean + spread * 8.0
            }
            var delay = stagger(count - 1 - j)
            flights.push({
                itemTitle: item.title || "",
                coverUrl: item.coverUrl || "",
                startX: item.x,
                startY: item.y,
                startW: item.width > 0 ? item.width : root.cardWidth,
                startH: item.height > 0 ? item.height : root.coverHeight,
                endX: targetX,
                endContentY: targetContentY,
                endW: root.cardWidth,
                endH: root.coverHeight,
                endTilt: tilt,
                delayMs: delay,
                flyDuration: root.gatherDuration,
                zOrder: count - j
            })
        }
        gatherOverlayModel.append(flights)
        return stagger(count - 1) + gatherDuration + 20
    }

    function tileViewportRect(index) {
        var gx = gridX(index)
        var gy = gridY(index) - flickable.contentY
        return { x: gx, y: gy, width: cardWidth, height: coverHeight }
    }

    function parentPileOrigin() {
        if (tileModel.count === 0 || !tileModel.get(0).parentPile) return {}
        const rect = tileViewportRect(0)
        rect.y = Math.max(-rect.height, rect.y)
        rect.pileCount = resolvePile("__parent__").length
        rect.lean = tileModel.get(0).lean
        return rect
    }

    function spreadFromPile(sourceX, sourceY, sourceW, sourceH, pileCount, sourceLean, excludedKey) {
        root.openSourceX = sourceX
        root.openSourceY = sourceY
        root.openSourceW = sourceW > 0 ? sourceW : root.cardWidth
        root.openSourceH = sourceH > 0 ? sourceH : root.coverHeight
        root.openPileCount = pileCount
        root.openLean = sourceLean
        const visibleTiles = []

        var first = -1
        var last = -1
        const top = flickable.contentY
        const bottom = top + flickable.height
        const range = gridRange(top, bottom)
        for (let slot = range.first; slot < range.end; ++slot) {
            const i = modelRows[slot]
            const tile = tileModel.get(i)
            const y = gridY(tile.gridIndex)
            if (tile.parentPile || tile.tileKey === excludedKey || y + cardHeight <= top || y >= bottom) continue
            visibleTiles.push(i)
            if (first < 0 || tile.gridIndex < first) first = tile.gridIndex
            last = Math.max(last, tile.gridIndex)
        }
        root.firstSpreadIndex = first
        // Only animate the initial viewport. Scrolling never replays the transition.
        for (const index of visibleTiles) {
            const card = tileRepeater.itemAt(index)
            if (card) card.triggerOpenFlight()
        }
        return first < 0 ? 20 : stagger(last - first) + spreadDuration + 20
    }

    function scrollForIndex(index) {
        return clampScroll(Math.floor(index / columns) * rowHeight)
    }

    function hitTestCard(vx, vy) {
        var cy = flickable.contentY
        const row = Math.floor((vy + cy - gridTop + rowGap / 2) / rowHeight)
        if (row < 0) return null
        const end = Math.min((row + 1) * columns, modelRows.length)
        for (let slot = row * columns; slot < end; ++slot) {
            const i = modelRows[slot]
            var it = tileModel.get(i)
            var x = gridX(it.gridIndex)
            var y = gridY(it.gridIndex) - cy
            if (vx >= x && vx <= x + cardWidth && vy >= y && vy <= y + cardHeight) {
                return {
                    modelIndex: i,
                    gridIndex: it.gridIndex,
                    key: it.tileKey,
                    id: it.tileId,
                    title: it.title,
                    folder: it.folder,
                    parentPile: !!it.parentPile,
                    coverUrl: it.coverUrl,
                    lean: it.lean,
                    vx: x,
                    vy: y
                }
            }
        }
        return null
    }

    // Bind only the source card. It stays loaded when auto-scroll takes it
    // outside the buffer, and the previous card is restored on cancellation.
    Binding {
        target: {
            if (!root.dragging || root.dragIndex < 0 || !root.dragKey) return null
            const row = root.modelRows[root.dragIndex]
            const card = row === undefined ? null : tileRepeater.itemAt(row)
            return card && card.itemKey === root.dragKey ? card : null
        }
        property: "isDraggedSource"
        value: true
    }

    function flyGhostIntoFolder(dragKey, targetKey, startX, startY, itemId, coverUrl, title) {
        if (!targetKey) return false
        for (var i = 0; i < tileModel.count; ++i) {
            var item = tileModel.get(i)
            if (item.tileKey !== targetKey) continue
            var destX = gridX(item.gridIndex) + cardWidth * 0.11
            var destY = gridY(item.gridIndex) + coverHeight * 0.08
            gatherOverlayModel.append({
                startX: startX,
                startY: startY,
                startW: cardWidth,
                startH: coverHeight,
                endX: destX,
                endContentY: destY,
                endW: cardWidth * 0.74,
                endTilt: item.lean || 0,
                coverUrl: resolveCoverUrl(itemId, coverUrl) || "",
                itemTitle: title || "",
                delayMs: 0,
                flyDuration: 240,
                zOrder: 920
            })
            returnGatherTimer.restart()
            root.draggedMovedKey = dragKey
            root.settlingKey = dragKey
            settleRevealTimer.interval = 340
            settleRevealTimer.restart()
            var card = tileRepeater.itemAt(i)
            if (card && typeof card.triggerCatchPulse === "function")
                card.triggerCatchPulse()
            return true
        }
        return false
    }

    function settleDragGhost(startX, startY, destSlot, itemId, coverUrl, title) {
        if (destSlot < 0 || destSlot >= modelRows.length) return false
        var destX = gridX(destSlot)
        var destContentY = gridY(destSlot)
        if (Math.abs(destX - startX) < 1 && Math.abs(destContentY - flickable.contentY - startY) < 1)
            return false
        gatherOverlayModel.append({
            startX: startX,
            startY: startY,
            startW: cardWidth,
            startH: coverHeight,
            endX: destX,
            endContentY: destContentY,
            endW: cardWidth,
            endTilt: 0,
            coverUrl: resolveCoverUrl(itemId, coverUrl) || "",
            itemTitle: title || "",
            delayMs: 0,
            flyDuration: 260,
            zOrder: 920
        })
        returnGatherTimer.restart()
        return true
    }

    function cancelDrag() {
        dragScrollTimer.stop()
        root.pressActive = false
        root.pressKey = ""
        root.pressIndex = -1
        var wasDragging = root.dragging
        root.dragging = false
        root.dragKey = ""
        root.dragIndex = -1
        setDropTarget()
        if (wasDragging && bridge) {
            bridge.setDraggingState(false)
        }
    }

    // Publish only the final hit so movement within a folder never restarts its fan.
    function setDropTarget(kind = "", key = "", id = "", insertion = -1) {
        root.dropTargetKey = key
        root.dropTargetId = id
        root.dropInsertIndex = insertion
        root.dropKind = kind
    }

    function updateDropTarget(vx, vy) {
        if (!root.dragging || !root.dragKey || !bridge) return setDropTarget()

        var canReorder = bridge.manualSort
        if (!modelRows.length) return setDropTarget()
        var minInsertIdx = tileModel.get(modelRows[0]).parentPile ? 1 : 0
        var halfGap = Math.min(gridGap * 0.5, 10.0)
        var cy = flickable.contentY

        // Include the insertion tolerance above and below a row.
        const localY = vy + cy - gridTop
        const start = Math.max(0, Math.floor((localY - 8) / rowHeight)) * columns
        const end = Math.min((Math.floor((localY + 8) / rowHeight) + 1) * columns, modelRows.length)
        for (let slot = start; slot < end; ++slot) {
            var c = tileModel.get(modelRows[slot])
            var cx = gridX(c.gridIndex)
            var cyTop = gridY(c.gridIndex) - cy
            if (vx < cx || vx > cx + cardWidth || vy < cyTop || vy > cyTop + cardHeight) continue
            if (c.tileKey === root.dragKey) return setDropTarget()
            var fraction = cardWidth > 0 ? (vx - cx) / cardWidth : 0.5
            if (c.parentPile || (c.folder && fraction >= 0.2 && fraction <= 0.8)) {
                if (bridge.canDropIntoFolder(root.dragKey, c.tileId))
                    return setDropTarget("into", c.tileKey, c.tileId)
                if (c.parentPile) return setDropTarget()
            }
            if (canReorder) {
                var after = vx >= (cx + cardWidth / 2)
                var insertIdx = Math.max(minInsertIdx, after ? (c.gridIndex + 1) : c.gridIndex)
                if (insertIdx !== root.dragIndex && insertIdx !== root.dragIndex + 1) {
                    root.dropLineX = after ? (cx + cardWidth + halfGap) : (cx - halfGap)
                    root.dropLineTop = cyTop
                    root.dropLineBottom = cyTop + coverHeight
                    return setDropTarget("insert", "", "", insertIdx)
                }
            }
            return setDropTarget()
        }

        if (!canReorder) return setDropTarget()
        // Nearest card on the same row
        var nearest = null
        var bestDist = 1e9
        for (let slot = start; slot < end; ++slot) {
            var item = tileModel.get(modelRows[slot])
            if (item.parentPile) continue
            var ix = gridX(item.gridIndex)
            var iy = gridY(item.gridIndex) - cy
            if (vy < iy - 8 || vy > iy + cardHeight + 8) continue
            var dist = Math.abs(vx - (ix + cardWidth / 2))
            if (dist < bestDist) {
                bestDist = dist
                nearest = { gridIndex: item.gridIndex, x: ix, y: iy }
            }
        }
        if (!nearest) return setDropTarget()
        var afterNearest = vx >= (nearest.x + cardWidth / 2)
        var ins = Math.max(minInsertIdx, afterNearest ? (nearest.gridIndex + 1) : nearest.gridIndex)
        if (ins !== root.dragIndex && ins !== root.dragIndex + 1) {
            root.dropLineX = afterNearest ? (nearest.x + cardWidth + halfGap) : (nearest.x - halfGap)
            root.dropLineTop = nearest.y
            root.dropLineBottom = nearest.y + coverHeight
            return setDropTarget("insert", "", "", ins)
        }
        setDropTarget()
    }

    onZoomChanged: {
        scrollAnim.stop()
        root.resizing = true
        root.flipEnabled = false
        cancelDrag()
        resizeResetTimer.restart()
        flickable.contentY = clampScroll(flickable.contentY)
        requestVisibleCovers()
    }

    onWidthChanged: {
        scrollAnim.stop()
        root.resizing = true
        root.flipEnabled = false
        cancelDrag()
        resizeResetTimer.restart()
        flickable.contentY = clampScroll(flickable.contentY)
    }

    onHeightChanged: {
        flickable.contentY = clampScroll(flickable.contentY)
        requestVisibleCovers()
    }

    onMaxScrollYChanged: scrollAnim.stop()

    Timer {
        id: resizeResetTimer
        interval: 80
        onTriggered: {
            root.requestVisibleCovers()
            root.resizing = false
            if (!root.openingAnimActive && !root.closingAnimActive) {
                root.flipEnabled = true
            }
        }
    }

    Timer {
        id: transitionTimer
        onTriggered: {
            gatherOverlayModel.clear()
            root.openingAnimActive = false
            root.closingAnimActive = false
            root.flipEnabled = true
            if (bridge) {
                bridge.reportTransitionActive(false)
                if (bridge.benchmarking) {
                    var elapsed = Date.now() - root.benchStartMs
                    bridge.reportBenchmarkFrame(elapsed, true, true)
                }
            }
        }
    }

    Timer {
        id: dragScrollTimer
        interval: 16
        repeat: true
        onTriggered: {
            if (!root.dragging) {
                stop()
                return
            }
            var zone = 48.0
            var delta = 0
            if (root.dragY < zone) {
                delta = -Math.max(4, Math.round((zone - root.dragY) / zone * 16.0))
            } else if (root.dragY > root.height - zone) {
                delta = Math.max(4, Math.round((root.dragY - (root.height - zone)) / zone * 16.0))
            }
            if (delta !== 0) {
                var nextY = clampScroll(flickable.contentY + delta)
                if (nextY !== flickable.contentY) {
                    flickable.contentY = nextY
                }
            }
        }
    }

    FrameAnimation {
        running: bridge ? (bridge.benchmarking && (root.openingAnimActive || root.closingAnimActive)) : false
        onTriggered: {
            if (!bridge) return
            var elapsed = Date.now() - root.benchStartMs
            var interactive = root.openingAnimActive ? (elapsed >= 60) : (elapsed >= 45)
            bridge.reportBenchmarkFrame(elapsed, interactive, false)
        }
    }

    Timer {
        id: returnGatherTimer
        interval: 340
        onTriggered: {
            if (!root.openingAnimActive && !root.closingAnimActive) {
                gatherOverlayModel.clear()
            }
        }
    }

    Timer {
        id: reorderCommitTimer
        interval: 600
        onTriggered: {
            root.committedDragIndex = -1
            root.committedTargetSlot = -1
        }
    }

    Timer {
        id: settleRevealTimer
        interval: 260
        onTriggered: {
            root.settlingKey = ""
        }
    }

    ListModel { id: tileModel }
    ListModel { id: gatherOverlayModel }

    Connections {
        target: bridge
        function onTilesChanged() {
            root.syncTilesFromBridge()
        }
        function onTileSelectionChanged(gridIndex, key, selected) {
            const row = root.modelRows[gridIndex]
            if (row !== undefined && tileModel.get(row).tileKey === key)
                tileModel.setProperty(row, "selected", selected)
        }
        function onCoverReady(bookId, fileUrl) {
            root.coverUrlMap[bookId] = fileUrl
            Qt.callLater(root.refreshCovers)
        }
        function onScrollToY(y) {
            scrollAnim.stop()
            const target = root.clampScroll(y)
            if (target === flickable.contentY) root.requestVisibleCovers()
            else flickable.contentY = target
        }
        function onCancelDragRequested() {
            root.cancelDrag()
        }
        function onMoveBooksToFolder(keys, targetFolderKey) {
            if (!targetFolderKey || !keys) return
            var next = {}
            var existing = root.pendingMoveTargets || {}
            for (var k in existing) next[k] = existing[k]
            for (var i = 0; i < keys.length; ++i) next[keys[i]] = targetFolderKey
            root.pendingMoveTargets = next
        }
        function onStartFolderOpen(sourceX, sourceY, sourceW, sourceH, pileCount, sourceLean, remainingItems) {
            scrollAnim.stop()
            transitionTimer.stop()
            gatherOverlayModel.clear()
            root.closingAnimActive = false
            root.flipEnabled = false
            root.openingAnimActive = true
            flickable.contentY = 0
            root.benchStartMs = Date.now()
            root.benchReportedInteractive = false
            if (bridge) bridge.reportTransitionActive(true)

            const spreadMs = root.spreadFromPile(sourceX, sourceY, sourceW, sourceH, pileCount, sourceLean, "")
            transitionTimer.interval = Math.max(spreadMs, root.gatherIntoPile("__parent__", remainingItems))
            transitionTimer.restart()
        }
        function onStartFolderClose(targetKey, leavingItems, targetScrollY, parentOrigin) {
            transitionTimer.stop()
            root.openingAnimActive = false
            root.closingAnimActive = false
            root.flipEnabled = false
            root.closingAnimActive = true
            scrollAnim.stop()
            flickable.contentY = root.clampScroll(targetScrollY)
            root.benchStartMs = Date.now()
            root.benchReportedInteractive = false
            if (bridge) bridge.reportTransitionActive(true)

            const spreadMs = parentOrigin.width > 0
                ? root.spreadFromPile(parentOrigin.x, parentOrigin.y, parentOrigin.width, parentOrigin.height,
                                      parentOrigin.pileCount, parentOrigin.lean, targetKey)
                : 0
            transitionTimer.interval = Math.max(spreadMs, root.gatherIntoPile(targetKey, leavingItems))
            transitionTimer.restart()
        }
    }

    Component.onCompleted: {
        syncTilesFromBridge()
        Qt.callLater(function() { root.flipEnabled = true })
    }

    // --- Reusable book cover face component ---
    component CoverFace: Item {
        id: face
        property string coverUrl: ""
        property string placeholderTitle: ""
        property bool raised: false
        property bool immediateCover: false
        readonly property int variant: (placeholderTitle.length + (placeholderTitle.charCodeAt(0) || 0)) % 5
        readonly property color cloth: ["#364f43", "#753e32", "#344857", "#574439", "#565638"][variant]

        // Paper edge and a restrained, harder contact shadow along the binding.
        Rectangle {
            x: 2; y: face.raised ? 8 : 4
            width: parent.width; height: parent.height
            color: bridge ? bridge.shadow : "#1d1b140f"
            opacity: face.raised ? 1 : 0.63
            Behavior on y { NumberAnimation { duration: 140; easing.type: Easing.OutCubic } }
            Behavior on opacity { NumberAnimation { duration: 140; easing.type: Easing.OutCubic } }
        }
        Rectangle {
            x: 1; y: 2
            width: parent.width; height: parent.height
            color: bridge && bridge.isDark ? "#817d71" : "#dfdacb"
            border.color: "#32000000"
        }
        Rectangle {
            anchors.fill: parent
            clip: true
            color: bridge ? bridge.placeholderTop : "#ebe6da"

            // A two-tone, typeset jacket for documents without cover art.
            Loader {
                anchors.fill: parent
                active: face.visible && coverImg.status !== Image.Ready
                sourceComponent: Item {
                    readonly property real inset: width * 0.14
                    Rectangle {
                        width: parent.width
                        height: parent.height * 0.27
                        anchors.bottom: parent.bottom
                        color: face.cloth
                        Rectangle {
                            width: parent.width * 0.22; height: 2
                            x: parent.width * 0.14; y: parent.height * 0.49
                            color: "#dec79e"
                        }
                    }
                    Rectangle {
                        x: parent.inset; y: parent.height * 0.13
                        width: parent.width - x * 2; height: 1
                        color: bridge ? bridge.ink2 : "#696358"
                    }
                    Text {
                        x: parent.inset; y: parent.height * 0.19
                        width: parent.width - x * 2
                        height: parent.height * 0.50
                        text: face.placeholderTitle
                        textFormat: Text.PlainText
                        color: bridge ? bridge.ink : "#242a26"
                        font.family: "serif"
                        font.weight: Font.DemiBold
                        font.pixelSize: Math.round(face.width * 0.126)
                        wrapMode: Text.Wrap
                        elide: Text.ElideRight
                        maximumLineCount: 4
                    }
                }
            }

            Image {
                id: coverImg
                anchors.fill: parent
                source: face.coverUrl
                asynchronous: !face.immediateCover
                mipmap: false
                smooth: true
                fillMode: Image.PreserveAspectCrop
                opacity: status === Image.Ready ? 1.0 : 0.0
                Behavior on opacity {
                    enabled: !face.immediateCover
                    NumberAnimation { duration: 120; easing.type: Easing.OutQuad }
                }
            }

            Rectangle {
                anchors.fill: parent
                color: "transparent"
                border.color: "#26000000"
            }
        }
    }

    // Dense stacks overlap at subpixel spacing. Keep both ends intact and
    // sample the interior in source order, with stable slots throughout a fan.
    readonly property int pilePreviewLimit: 128
    function previewLayer(index, count) {
        if (count <= pilePreviewLimit || index < 8) return index
        if (index >= pilePreviewLimit - 8) return count - (pilePreviewLimit - index)
        return 7 + Math.round((index - 7) * (count - 15) / (pilePreviewLimit - 15))
    }

    component PileFace: Item {
        id: face
        property string coverUrl: ""
        property bool showShadow: true

        Rectangle {
            visible: face.showShadow
            x: 1; y: 4
            width: parent.width; height: parent.height
            radius: 5
            color: bridge ? bridge.shadow : "#1d1b140f"
        }

        Rectangle {
            id: surfaceRect
            anchors.fill: parent
            radius: 4
            clip: true
            gradient: Gradient {
                GradientStop { position: 0.0; color: bridge ? bridge.placeholderTop : "#ebe6da" }
                GradientStop { position: 1.0; color: bridge ? bridge.placeholderBottom : "#ddd6c5" }
            }

            Image {
                id: coverImg
                anchors.fill: parent
                source: face.coverUrl
                asynchronous: true
                mipmap: false
                smooth: true
                fillMode: Image.PreserveAspectCrop
                opacity: status === Image.Ready ? 1.0 : 0.0
                Behavior on opacity {
                    NumberAnimation { duration: 120; easing.type: Easing.OutQuad }
                }
            }
        }
    }

    // --- Scrollable shelf grid ---
    // Allocate motion objects only for participating cards. Each card owns
    // its animation so removing a delegate also cancels an unfinished flight.
    Component {
        id: openFlightComponent
        SequentialAnimation {
            id: flight
            required property Item card
            PauseAnimation { duration: flight.card.flightDelay }
            NumberAnimation {
                target: flight.card; property: "remaining"; to: 0; duration: root.spreadDuration
                easing.type: Easing.BezierSpline; easing.bezierCurve: [0.23, 0.32, 0.28, 1.0, 1.0, 1.0]
            }
            onFinished: {
                card.openFlightAnim = null
                card.flightActive = false
                destroy()
            }
        }
    }

    Component {
        id: catchPulseComponent
        SequentialAnimation {
            id: pulse
            required property Item card
            PauseAnimation { duration: 210 }
            NumberAnimation { target: pulse.card; property: "catchScale"; to: 1.035; duration: 90; easing.type: Easing.InOutSine }
            NumberAnimation { target: pulse.card; property: "catchScale"; to: 1.0; duration: 130; easing.type: Easing.InOutSine }
            onFinished: destroy()
        }
    }

    Flickable {
        id: flickable
        anchors.fill: parent
        contentWidth: width
        contentHeight: root.totalContentHeight
        boundsBehavior: Flickable.StopAtBounds
        flickableDirection: Flickable.VerticalFlick
        interactive: false
        clip: true

        onContentYChanged: {
            if (bridge) bridge.setScrollY(contentY)
            if (root.dragging) root.updateDropTarget(root.dragX, root.dragY)
            root.requestVisibleCovers(true)
        }

        WheelScroll {
            id: scrollAnim
            target: flickable
            property: "contentY"
        }

        Item {
            id: gridContainer
            width: flickable.width
            height: root.totalContentHeight
            Repeater {
                id: tileRepeater
                model: tileModel

                Item {
                    id: tileItem
                    readonly property string itemKey: model.tileKey
                    readonly property string itemId: model.tileId
                    readonly property string itemTitle: model.title
                    readonly property string subtitleText: model.subtitle
                    readonly property real readProgress: Math.max(0, Math.min(1, model.progress))
                    readonly property bool isFolder: model.folder
                    readonly property bool isParentPile: !!model.parentPile
                    readonly property bool isSelected: model.selected
                    readonly property int itemLean: model.lean
                    readonly property int itemGridIndex: model.gridIndex
                    readonly property string resolvedBookCover: !needsVisuals || isFolder ? "" : root.resolveCoverUrl(itemId, model.coverUrl)
                    readonly property var folderPile: needsVisuals && isFolder ? root.resolvePile(itemKey) : []
                    readonly property bool isHovered: needsVisuals && !root.dragging && root.hoveredKey === itemKey
                    readonly property bool isDropTarget: needsVisuals && root.dragging && root.dropKind === "into" && root.dropTargetKey === itemKey
                    property bool isDraggedSource: false

                    readonly property int visualGridIndex: root.previewGridIndex(itemGridIndex)
                    readonly property real targetX: root.gridX(visualGridIndex)
                    readonly property real targetY: root.gridY(visualGridIndex)

                    x: targetX
                    y: targetY
                    width: root.cardWidth
                    height: root.cardHeight
                    // Follow the animated position when sorting moves a card through the viewport.
                    readonly property int displayRow: flipYAnim.running
                        ? Math.floor((y - root.gridTop) / root.rowHeight) : -1
                    property bool inBuffer: false
                    readonly property bool needsVisuals: flightActive || isDraggedSource ||
                        (flipYAnim.running
                            ? displayRow >= root.firstBufferedRow && displayRow < root.bufferEndRow
                            : inBuffer)
                    readonly property bool visualsLoaded: visualLoader.status === Loader.Ready
                    visible: needsVisuals
                    opacity: (isDraggedSource || itemKey === root.settlingKey) ? 0.0 : 1.0
                    z: flightActive ? (1000 + root.tileCount - itemGridIndex) : (isDropTarget ? 50 : (isHovered ? 20 : 1))

                    Behavior on x {
                        enabled: (model.animateMove || root.dragging || root.reorderPreviewActive) && root.flipEnabled && !root.openingAnimActive && !root.closingAnimActive && !root.resizing
                        NumberAnimation {
                            id: flipXAnim
                            duration: (root.dragging || root.reorderPreviewActive) ? 220 : 300
                            easing.type: Easing.BezierSpline
                            easing.bezierCurve: [0.25, 0.30, 0.30, 1.0, 1.0, 1.0]
                        }
                    }
                    Behavior on y {
                        enabled: (model.animateMove || root.dragging || root.reorderPreviewActive) && root.flipEnabled && !root.openingAnimActive && !root.closingAnimActive && !root.resizing
                        NumberAnimation {
                            id: flipYAnim
                            duration: (root.dragging || root.reorderPreviewActive) ? 220 : 300
                            easing.type: Easing.BezierSpline
                            easing.bezierCurve: [0.25, 0.30, 0.30, 1.0, 1.0, 1.0]
                        }
                    }

                    // --- Folder open flight state ---
                    property bool flightActive: false
                    property real flightDx: 0
                    property real flightDy: 0
                    property real flightScale: 1.0
                    property real flightRot: 0
                    property real remaining: 0
                    readonly property real poseRemaining: root.settle(remaining)
                    property int flightDelay: 0
                    property real catchScale: 1.0

                    Component.onCompleted: {
                        if (model.spawnAnim && root.flipEnabled) {
                            flightDelay = 0
                            flightDx = model.spawnDx
                            flightDy = model.spawnDy
                            flightScale = 0.84
                            flightRot = 0
                            remaining = 1
                            flightActive = true
                            startFlight()
                        } else if (model.catchPulse && root.flipEnabled) {
                            catchPulseComponent.createObject(tileItem, {card: tileItem}).start()
                        }
                    }

                    property SequentialAnimation openFlightAnim: null
                    function triggerCatchPulse() {
                        catchPulseComponent.createObject(tileItem, {card: tileItem}).start()
                    }
                    function startFlight() {
                        if (!openFlightAnim)
                            openFlightAnim = openFlightComponent.createObject(tileItem, {card: tileItem})
                        openFlightAnim.start()
                    }

                    function triggerOpenFlight() {
                        if (openFlightAnim) openFlightAnim.stop()
                        var animIdx = (tileModel.count > 0 && tileModel.get(0).parentPile) ? Math.max(0, itemGridIndex - 1) : itemGridIndex
                        var sDx = (root.openSourceX + root.openSourceW / 2) - (targetX + root.cardWidth / 2)
                        var sDy = (root.openSourceY + root.openSourceH / 2) - (targetY - flickable.contentY + root.coverHeight / 2)
                        var sScale = root.cardWidth > 0 ? (root.openSourceW / root.cardWidth) : 1.0
                        var sTilt = 0
                        if (animIdx < root.openPileCount) {
                            var spread = root.openPileCount <= 1 ? 0 : (1.0 - 2.0 * animIdx / (root.openPileCount - 1))
                            sTilt = root.openLean + spread * 8.0
                        }
                        flightDelay = root.stagger(itemGridIndex - root.firstSpreadIndex)
                        flightDx = sDx
                        flightDy = sDy
                        flightScale = sScale
                        flightRot = sTilt
                        remaining = 1
                        flightActive = true
                        startFlight()
                    }

                    // Keep geometry and animation state, but only build buffered card contents.
                    Loader {
                        id: visualLoader
                        anchors.fill: parent
                        active: tileItem.needsVisuals
                        sourceComponent: Item {
                            // --- Cover or Folder stack container ---
                            Item {
                                id: coverBox
                                x: 0
                                y: !tileItem.isFolder && tileItem.isHovered && !tileItem.flightActive ? -4 : 0
                                width: root.cardWidth
                                height: root.coverHeight

                                Behavior on y {
                                    NumberAnimation { duration: 140; easing.type: Easing.OutCubic }
                                }

                                transform: [
                                    Rotation {
                                        origin.x: coverBox.width / 2
                                        origin.y: coverBox.height * 0.9
                                        angle: tileItem.flightRot * tileItem.poseRemaining
                                    },
                                    Scale {
                                        origin.x: coverBox.width / 2
                                        origin.y: coverBox.height / 2
                                        xScale: (1 + (tileItem.flightScale - 1) * tileItem.poseRemaining) * tileItem.catchScale
                                        yScale: (1 + (tileItem.flightScale - 1) * tileItem.poseRemaining) * tileItem.catchScale
                                    },
                                    Translate {
                                        x: tileItem.flightDx * tileItem.remaining
                                        y: tileItem.flightDy * tileItem.remaining
                                    }
                                ]

                                // Single book cover
                                CoverFace {
                                    visible: !tileItem.isFolder
                                    anchors.fill: parent
                                    coverUrl: tileItem.resolvedBookCover
                                    placeholderTitle: tileItem.itemTitle
                                    raised: tileItem.isHovered
                                }

                                // Empty folder dashed outline
                                Canvas {
                                    id: emptyFolderCanvas
                                    visible: tileItem.isFolder && tileItem.folderPile.length === 0
                                    anchors.fill: parent
                                    property color strokeColor: bridge ? bridge.emptyDashed : "#a59d8a"
                                    onStrokeColorChanged: requestPaint()
                                    onWidthChanged: requestPaint()
                                    onHeightChanged: requestPaint()
                                    onPaint: {
                                        var ctx = getContext("2d")
                                        ctx.clearRect(0, 0, width, height)
                                        ctx.strokeStyle = strokeColor
                                        ctx.lineWidth = 1.5
                                        ctx.setLineDash([5, 4])
                                        var r = 4
                                        var x0 = 1, y0 = 1, w = width - 2, h = height - 2
                                        ctx.beginPath()
                                        ctx.moveTo(x0 + r, y0)
                                        ctx.lineTo(x0 + w - r, y0)
                                        ctx.quadraticCurveTo(x0 + w, y0, x0 + w, y0 + r)
                                        ctx.lineTo(x0 + w, y0 + h - r)
                                        ctx.quadraticCurveTo(x0 + w, y0 + h, x0 + w - r, y0 + h)
                                        ctx.lineTo(x0 + r, y0 + h)
                                        ctx.quadraticCurveTo(x0, y0 + h, x0, y0 + h - r)
                                        ctx.lineTo(x0, y0 + r)
                                        ctx.quadraticCurveTo(x0, y0, x0 + r, y0)
                                        ctx.closePath()
                                        ctx.stroke()
                                    }
                                }

                                // Keep the front cover in its own group so fanning never reloads it.
                                Repeater {
                                    id: pileLayers
                                    // Rest, hover and drop share a single continuous animation.
                                    property real fanStep: tileItem.isDropTarget ? 2 : (tileItem.isHovered && tileItem.isFolder ? 1 : 0)
                                    Behavior on fanStep {
                                        NumberAnimation { duration: 170; easing.type: Easing.OutCubic }
                                    }
                                    readonly property real fanWidth: root.cardWidth * (0.18 * Math.min(fanStep, 1) + 0.12 * Math.max(fanStep - 1, 0))
                                    readonly property real fanAngle: 8 + 5 * Math.min(fanStep, 1) + 6 * Math.max(fanStep - 1, 0)
                                    model: tileItem.folderPile.length ? 2 : 0

                                    Item {
                                        id: pileGroup
                                        required property int index
                                        readonly property bool front: index === 0
                                        z: front ? 0 : -1
                                        Repeater {
                                            model: pileGroup.front ? 1 : Math.max(0, Math.min(root.pilePreviewLimit, tileItem.folderPile.length) - 1)

                                            PileFace {
                                                id: pileCard
                                                readonly property int count: tileItem.folderPile.length
                                                readonly property int samples: Math.min(root.pilePreviewLimit, count)
                                                required property int index
                                                readonly property int slot: pileGroup.front ? samples - 1 : samples - 2 - index
                                                readonly property int layerIdx: root.previewLayer(slot, count)
                                                z: -index
                                                readonly property var entry: tileItem.folderPile[count - 1 - layerIdx]
                                                readonly property real spread: count <= 1 ? 0.0 : (2.0 * layerIdx / (count - 1) - 1.0)

                                                x: spread * pileLayers.fanWidth
                                                y: 0
                                                width: root.cardWidth
                                                height: root.coverHeight
                                                coverUrl: entry ? root.resolveCoverUrl(entry.id, entry.url) : ""

                                                transform: Rotation {
                                                    origin.x: pileCard.width / 2
                                                    origin.y: pileCard.height * 0.9
                                                    angle: tileItem.itemLean + pileCard.spread * pileLayers.fanAngle
                                                }
                                            }
                                        }

                                    }
                                }

                                Rectangle {
                                    visible: !tileItem.isFolder && tileItem.readProgress > 0
                                    width: parent.width; height: 2
                                    y: parent.height + 5
                                    color: bridge ? bridge.line : "#ded8cc"
                                    Rectangle {
                                        width: parent.width * tileItem.readProgress; height: parent.height
                                        color: bridge ? bridge.accent : "#215940"
                                    }
                                }

                                // Drop-into-folder highlight overlay & badge
                                Rectangle {
                                    visible: tileItem.isDropTarget
                                    anchors.fill: parent
                                    color: bridge ? Qt.rgba(bridge.accent.r, bridge.accent.g, bridge.accent.b, 0.16) : "#2a35573f"
                                    border.color: bridge ? bridge.accent : "#215940"
                                    border.width: 3

                                    Rectangle {
                                        anchors.left: parent.left
                                        anchors.right: parent.right
                                        anchors.bottom: parent.bottom
                                        anchors.leftMargin: 8
                                        anchors.rightMargin: 8
                                        anchors.bottomMargin: 8
                                        height: 24
                                        color: bridge ? bridge.accent : "#215940"

                                        Text {
                                            anchors.centerIn: parent
                                            text: tileItem.isParentPile ? "移至上一级" : "移入此文件夹"
                                            color: bridge ? bridge.onAccent : "#ffffff"
                                            font.pixelSize: 11
                                        }
                                    }
                                }

                                // Batch selection overlay & check badge (books only)
                                Item {
                                    visible: bridge ? (bridge.selectionMode && !tileItem.isFolder) : false
                                    anchors.fill: parent

                                    Rectangle {
                                        visible: tileItem.isSelected
                                        anchors.fill: parent
                                        color: bridge ? Qt.rgba(bridge.accent.r, bridge.accent.g, bridge.accent.b, 0.15) : "#2635573f"
                                        border.color: bridge ? bridge.accent : "#215940"
                                        border.width: 2.5
                                    }

                                    Rectangle {
                                        x: parent.width - 25
                                        y: 5
                                        width: 20
                                        height: 20
                                        color: tileItem.isSelected
                                            ? (bridge ? bridge.accent : "#215940")
                                            : "#48000000"
                                        border.color: tileItem.isSelected
                                            ? (bridge ? bridge.onAccent : "#ffffff")
                                            : "#e0ffffff"
                                        border.width: tileItem.isSelected ? 1.0 : 1.6

                                        Text {
                                            visible: tileItem.isSelected
                                            anchors.centerIn: parent
                                            text: "✓"
                                            color: bridge ? bridge.onAccent : "#ffffff"
                                            font.pixelSize: 12
                                            font.bold: true
                                        }
                                    }
                                }
                            }

                            // Title caption
                            Text {
                                x: 0
                                y: root.coverHeight + root.titleGap
                                width: root.cardWidth
                                height: root.titleHeight
                                id: caption
                                opacity: 1 - tileItem.remaining
                                textFormat: Text.PlainText
                                text: tileItem.itemTitle
                                color: bridge ? bridge.ink : "#242a26"
                                font.pixelSize: root.titleFontSize
                                font.weight: Font.Medium
                                horizontalAlignment: Text.AlignLeft
                                verticalAlignment: Text.AlignTop
                                wrapMode: Text.Wrap
                                elide: Text.ElideRight
                                maximumLineCount: 2
                            }
                            Text {
                                y: caption.y + caption.contentHeight + 3
                                width: root.cardWidth
                                visible: text.length > 0
                                opacity: 1 - tileItem.remaining
                                textFormat: Text.PlainText
                                text: tileItem.subtitleText
                                color: bridge ? bridge.ink2 : "#6f6a5e"
                                font.pixelSize: root.titleFontSize - 2
                                elide: Text.ElideMiddle
                            }
                        }
                    }
                }
            }
        }
    }

    // --- Empty shelf / empty folder message ---
    Text {
        visible: root.tileCount === 0 && !root.closingAnimActive
        anchors.centerIn: parent
        text: bridge ? bridge.emptyText : ""
        color: bridge ? bridge.ink2 : "#6f6a5e"
        font.pixelSize: 14
    }

    // --- Gather covers into a folder pile ---
    Item {
        anchors.fill: parent
        z: 900
        visible: gatherOverlayModel.count > 0

        Repeater {
            model: gatherOverlayModel

            CoverFace {
                id: leavingCard
                readonly property real dx: model.endX - model.startX
                readonly property real dy: model.endContentY - flickable.contentY - model.startY
                x: model.startX + dx * flyProgress
                y: model.startY + dy * flyProgress
                width: model.startW
                height: model.startH
                z: model.zOrder
                coverUrl: model.coverUrl
                placeholderTitle: model.itemTitle
                immediateCover: true
                property real flyProgress: 0.0
                readonly property real poseProgress: root.settle(flyProgress)
                readonly property int animDuration: (model.flyDuration && model.flyDuration > 0) ? model.flyDuration : root.gatherDuration
                readonly property real flyScale: model.startW > 0 ? 1 + (model.endW / model.startW - 1) * poseProgress : 1
                readonly property real flyRot: model.endTilt * poseProgress

                transform: [
                    Rotation {
                        origin.x: leavingCard.width / 2
                        origin.y: leavingCard.height * 0.9
                        angle: leavingCard.flyRot
                    },
                    Scale {
                        origin.x: leavingCard.width / 2
                        origin.y: leavingCard.height / 2
                        xScale: leavingCard.flyScale
                        yScale: leavingCard.flyScale
                    }
                ]

                Component.onCompleted: closeFlyAnim.start()

                SequentialAnimation {
                    id: closeFlyAnim
                    PauseAnimation { duration: model.delayMs }
                    ParallelAnimation {
                        NumberAnimation {
                            target: leavingCard; property: "flyProgress"; to: 1.0; duration: leavingCard.animDuration
                            easing.type: Easing.BezierSpline; easing.bezierCurve: [0.32, 0.12, 0.36, 1.0, 1.0, 1.0]
                        }
                        SequentialAnimation {
                            PauseAnimation { duration: Math.max(0, leavingCard.animDuration - 75) }
                            NumberAnimation { target: leavingCard; property: "opacity"; to: model.endW === model.startW ? 1.0 : 0.0; duration: 75; easing.type: Easing.OutQuad }
                        }
                    }
                }
            }
        }
    }

    // --- Manual-sort vertical insertion indicator (hidden during live slide preview) ---
    Item {
        visible: false
        anchors.fill: parent
        z: 950

        Rectangle {
            x: root.dropLineX - 1.5
            y: root.dropLineTop
            width: 3
            height: Math.max(0, root.dropLineBottom - root.dropLineTop)
            color: bridge ? bridge.accent : "#215940"
        }
        Rectangle {
            x: root.dropLineX - 4.5
            y: root.dropLineTop - 4.5
            width: 9; height: 9;
            color: bridge ? bridge.accent : "#215940"
        }
        Rectangle {
            x: root.dropLineX - 4.5
            y: root.dropLineBottom - 4.5
            width: 9; height: 9;
            color: bridge ? bridge.accent : "#215940"
        }
    }

    // --- Floating drag preview ghost ---
    Item {
        visible: root.dragging
        x: root.dragX - root.dragOffsetX
        y: root.dragY - root.dragOffsetY
        width: root.cardWidth
        height: root.cardHeight
        opacity: 0.78
        z: 1000

        CoverFace {
            visible: !root.dragFolder
            width: root.cardWidth
            height: root.coverHeight
            coverUrl: root.resolveCoverUrl(root.dragId, root.dragCoverUrl)
            placeholderTitle: root.dragTitle
        }

        Repeater {
            id: dragPile
            readonly property var entries: root.dragFolder && root.dragKey ? root.resolvePile(root.dragKey) : []
            readonly property int layers: entries.length
            model: Math.min(root.pilePreviewLimit, layers)

            PileFace {
                readonly property int layerIdx: root.previewLayer(index, dragPile.layers)
                readonly property var entry: dragPile.entries[dragPile.layers - 1 - layerIdx]
                readonly property real spread: dragPile.layers <= 1 ? 0.0 : (2.0 * layerIdx / (dragPile.layers - 1) - 1.0)
                width: root.cardWidth
                height: root.coverHeight
                coverUrl: entry ? root.resolveCoverUrl(entry.id, entry.url) : ""
                transform: Rotation {
                    origin.x: root.cardWidth / 2
                    origin.y: root.coverHeight * 0.9
                    angle: root.dragLean + spread * 8.0
                }
            }
        }

        Text {
            x: 0
            y: root.coverHeight + root.titleGap
            width: root.cardWidth
            height: root.titleHeight
            text: root.dragTitle
            color: bridge ? bridge.ink : "#242a26"
            font.pixelSize: 13
            wrapMode: Text.WrapAnywhere
            elide: Text.ElideRight
            maximumLineCount: 2
        }
    }

    // --- Unified pointer & wheel interaction layer ---
    MouseArea {
        id: pointerArea
        anchors.top: parent.top
        anchors.bottom: parent.bottom
        anchors.left: parent.left
        anchors.right: parent.right
        hoverEnabled: true
        acceptedButtons: Qt.LeftButton | Qt.RightButton | Qt.BackButton
        cursorShape: root.dragging
            ? Qt.ClosedHandCursor
            : (root.hoveredKey !== "" ? Qt.PointingHandCursor : Qt.ArrowCursor)

        onWheel: function(wheel) {
            if (filePickerModal.isOpen) {
                wheel.accepted = true
                return
            }
            if (wheel.modifiers & Qt.ControlModifier) {
                scrollAnim.stop()
                const raw = wheel.angleDelta.y !== 0 ? wheel.angleDelta.y : wheel.pixelDelta.y
                if (raw !== 0 && bridge) {
                    const factor = raw > 0 ? 1.08 : 1.0 / 1.08
                    bridge.setZoom(root.zoom * factor)
                    if (!root.openingAnimActive && !root.closingAnimActive) {
                        const hovered = root.hitTestCard(wheel.x, wheel.y)
                        root.hoveredKey = hovered ? hovered.key : ""
                    }
                }
                wheel.accepted = true
                return
            }
            const pixels = wheel.pixelDelta.y
            const angle = wheel.angleDelta.y
            if (pixels === 0 && angle === 0) return
            const useAngle = pixels === 0 || (Math.abs(pixels) < 30 && Math.abs(angle) >= 120)
            if (useAngle && !root.dragging) {
                scrollAnim.scrollByAngle(-angle, 0, root.maxScrollY)
            } else {
                scrollAnim.stop()
                const delta = useAngle ? angle * 0.6 : pixels
                flickable.contentY = root.clampScroll(flickable.contentY - delta)
            }
            wheel.accepted = true
        }

        onPressed: function(mouse) {
            scrollAnim.stop()
            root.pressActive = false
            root.pressKey = ""
            root.pressIndex = -1
            if (mouse.button === Qt.LeftButton && bridge && !bridge.selectionMode &&
                !root.openingAnimActive && !root.closingAnimActive) {
                var hit = root.hitTestCard(mouse.x, mouse.y)
                if (hit && !hit.parentPile) {
                    root.pressActive = true
                    root.pressX = mouse.x
                    root.pressY = mouse.y
                    root.pressKey = hit.key
                    root.pressIndex = hit.gridIndex
                    root.pressOffsetX = mouse.x - hit.vx
                    root.pressOffsetY = mouse.y - hit.vy
                }
            }
        }

        onPositionChanged: function(mouse) {
            if (mouse.buttons & Qt.LeftButton) {
                if (!root.dragging && root.pressActive && root.pressKey !== "" && bridge &&
                    !bridge.selectionMode && !root.openingAnimActive && !root.closingAnimActive) {
                    var dist = Math.abs(mouse.x - root.pressX) + Math.abs(mouse.y - root.pressY)
                    if (dist >= bridge.startDragDistance) {
                        var hit = root.hitTestCard(root.pressX, root.pressY)
                        if (hit && hit.key === root.pressKey) {
                            scrollAnim.stop()
                            root.dragging = true
                            root.dragKey = hit.key
                            root.dragIndex = hit.gridIndex
                            root.dragTitle = hit.title
                            root.dragFolder = hit.folder
                            root.dragId = hit.id
                            root.dragLean = hit.lean
                            root.dragCoverUrl = hit.coverUrl
                            root.dragOffsetX = root.pressOffsetX
                            root.dragOffsetY = root.pressOffsetY
                            root.dragX = mouse.x
                            root.dragY = mouse.y
                            root.hoveredKey = ""
                            settleRevealTimer.stop()
                            root.settlingKey = ""
                            bridge.setDraggingState(true)
                            dragScrollTimer.start()
                            root.updateDropTarget(mouse.x, mouse.y)
                        }
                    }
                    return
                }
                if (root.dragging) {
                    root.dragX = mouse.x
                    root.dragY = mouse.y
                    root.updateDropTarget(mouse.x, mouse.y)
                    return
                }
            } else if (root.dragging) {
                root.cancelDrag()
            }

            if (!root.dragging && !root.openingAnimActive && !root.closingAnimActive) {
                var hov = root.hitTestCard(mouse.x, mouse.y)
                root.hoveredKey = hov ? hov.key : ""
            }
        }

        onExited: {
            if (!root.dragging) root.hoveredKey = ""
        }

        onReleased: function(mouse) {
            root.pressActive = false
            root.pressKey = ""
            root.pressIndex = -1

            if (root.dragging && mouse.button === Qt.LeftButton) {
                var dKey = root.dragKey
                var dIdx = root.dragIndex
                var dKind = root.dropKind
                var dTargetKey = root.dropTargetKey
                var dTargetId = root.dropTargetId
                var dInsertIdx = root.dropInsertIndex
                var dGhostX = root.dragX - root.dragOffsetX
                var dGhostY = root.dragY - root.dragOffsetY
                var dId = root.dragId
                var dCoverUrl = root.dragCoverUrl
                var dTitle = root.dragTitle
                if (dKind === "into" && dTargetKey !== "") {
                    root.flyGhostIntoFolder(dKey, dTargetKey, dGhostX, dGhostY, dId, dCoverUrl, dTitle)
                } else if (dKind === "insert" && dInsertIdx >= 0) {
                    var destSlot = dInsertIdx > dIdx ? dInsertIdx - 1 : dInsertIdx
                    root.committedDragIndex = dIdx
                    root.committedTargetSlot = destSlot
                    reorderCommitTimer.restart()
                    if (root.settleDragGhost(dGhostX, dGhostY, destSlot, dId, dCoverUrl, dTitle)) {
                        root.settlingKey = dKey
                        settleRevealTimer.interval = 260
                        settleRevealTimer.restart()
                    }
                } else {
                    if (root.settleDragGhost(dGhostX, dGhostY, dIdx, dId, dCoverUrl, dTitle)) {
                        root.settlingKey = dKey
                        settleRevealTimer.interval = 260
                        settleRevealTimer.restart()
                    }
                }
                root.cancelDrag()
                if (bridge) {
                    if (dKind === "into" && dTargetId !== "") {
                        bridge.requestMoveIntoFolder(dKey, dTargetId)
                    } else if (dKind === "insert" && dInsertIdx >= 0) {
                        bridge.requestReorder(dIdx, dInsertIdx)
                    }
                }
                return
            }

            if (mouse.button === Qt.BackButton) {
                if (bridge) bridge.goBack()
                return
            }

            if (mouse.button === Qt.RightButton) {
                if (bridge && !bridge.selectionMode && !root.openingAnimActive && !root.closingAnimActive) {
                    var rhit = root.hitTestCard(mouse.x, mouse.y)
                    if (rhit) {
                        var g = pointerArea.mapToGlobal(mouse.x, mouse.y)
                        bridge.openContextMenu(rhit.key, g.x, g.y)
                    }
                }
                return
            }

            if (mouse.button === Qt.LeftButton && bridge) {
                var lhit = root.hitTestCard(mouse.x, mouse.y)
                if (lhit) {
                    bridge.activateTile(lhit.key, lhit.vx, lhit.vy, root.cardWidth, root.coverHeight)
                }
            }
        }
    }

    TransientScrollIndicator {
        id: scrollIndicator
        view: flickable
        z: 960
        held: scrollBarMouse.pressed

        MouseArea {
            id: scrollBarMouse
            anchors.fill: parent
            anchors.leftMargin: -5
            cursorShape: Qt.SizeVerCursor
            property real dragStartY: 0
            property real startContentY: 0

            onPressed: function(mouse) {
                scrollAnim.stop()
                dragStartY = mapToItem(root, mouse.x, mouse.y).y
                startContentY = flickable.contentY
            }

            onPositionChanged: function(mouse) {
                if (!pressed) return
                const dy = mapToItem(root, mouse.x, mouse.y).y - dragStartY
                const nextY = startContentY + dy / Math.max(1, scrollIndicator.travel) * root.maxScrollY
                flickable.contentY = root.clampScroll(nextY)
            }
        }
    }

    FilePicker {
        id: filePickerModal
        anchors.fill: parent
        z: 1000
        bridge: typeof bridge !== "undefined" ? bridge : null
        picker: typeof filePicker !== "undefined" ? filePicker : null
    }
}
