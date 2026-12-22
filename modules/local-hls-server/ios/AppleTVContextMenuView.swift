import ExpoModulesCore
import UIKit

/// Ultra-lightweight pure UIKit card container with `UITapGestureRecognizer` + `UIContextMenuInteraction`.
/// Replaces SwiftUI `<Host><ContextMenu><RNHostView>` on scrolling grids/shelves:
/// - Zero `UIHostingController`, zero `RNHostView`, zero eager menu allocations during scroll.
/// - `UIMenu` is built lazily ONLY when the user long-presses the poster.
/// - Tap fires immediately (0ms) and automatically yields to scroll pan & long-press lift.
public final class AppleTVContextMenuView: ExpoView, UIContextMenuInteractionDelegate, UIGestureRecognizerDelegate {
  let onTap = EventDispatcher()
  let onMenuAction = EventDispatcher()

  var cornerRadius: CGFloat = 12.0
  var hasOpen: Bool = true
  var hasSelectList: Bool = false
  var currentListId: Int = -1
  var hasToggleWatchlist: Bool = false
  var isInWatchlist: Bool = false
  var hasToggleFav: Bool = false
  var isFav: Bool = false
  var hasRemoveFromLibrary: Bool = false

  private let tapGesture = UITapGestureRecognizer()

  private static let yummyLists: [(id: Int, title: String, symbol: String)] = [
    (0, "Смотрю", "play.circle"),
    (1, "В планах", "bookmark"),
    (2, "Просмотрено", "checkmark.circle"),
    (5, "Отложено", "clock"),
    (3, "Брошено", "xmark.circle"),
  ]

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    backgroundColor = .clear
    clipsToBounds = false
    isUserInteractionEnabled = true

    tapGesture.addTarget(self, action: #selector(handleTap))
    tapGesture.cancelsTouchesInView = false
    tapGesture.delegate = self
    addGestureRecognizer(tapGesture)

    let interaction = UIContextMenuInteraction(delegate: self)
    addInteraction(interaction)
  }

  @objc private func handleTap() {
    guard hasOpen else { return }
    onTap([:])
  }

  // MARK: - UIGestureRecognizerDelegate

  public func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    return false
  }

  // MARK: - UIContextMenuInteractionDelegate

  public func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    configurationForMenuAtLocation location: CGPoint
  ) -> UIContextMenuConfiguration? {
    return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] _ in
      guard let self else { return UIMenu(children: []) }
      return self.buildMenu()
    }
  }

  public func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    previewForHighlightingMenuWithConfiguration configuration: UIContextMenuConfiguration
  ) -> UITargetedPreview? {
    return makeTargetedPreview()
  }

  public func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    previewForDismissingMenuWithConfiguration configuration: UIContextMenuConfiguration
  ) -> UITargetedPreview? {
    return makeTargetedPreview()
  }

  private func makeTargetedPreview() -> UITargetedPreview? {
    guard window != nil, bounds.width > 0, bounds.height > 0 else { return nil }
    let params = UIPreviewParameters()
    params.backgroundColor = .clear
    params.visiblePath = UIBezierPath(roundedRect: bounds, cornerRadius: cornerRadius)
    return UITargetedPreview(view: self, parameters: params)
  }

  private func buildMenu() -> UIMenu {
    var topActions: [UIMenuElement] = []

    if hasOpen {
      topActions.append(
        UIAction(
          title: "Перейти к аниме",
          image: UIImage(systemName: "info.circle")
        ) { [weak self] _ in
          self?.onMenuAction(["action": "open"])
        }
      )
    }

    if hasSelectList {
      let listActions = Self.yummyLists.map { item -> UIAction in
        let isCurrent = item.id == currentListId
        let iconName = isCurrent ? "checkmark" : item.symbol
        return UIAction(
          title: item.title,
          image: UIImage(systemName: iconName),
          state: isCurrent ? .on : .off
        ) { [weak self] _ in
          self?.onMenuAction(["action": "selectList", "listId": item.id])
        }
      }
      topActions.append(
        UIMenu(
          title: "Статус списка",
          image: UIImage(systemName: "list.bullet"),
          children: listActions
        )
      )
    } else if hasToggleWatchlist {
      topActions.append(
        UIAction(
          title: isInWatchlist ? "Убрать из Моего списка" : "Добавить в Мой список",
          image: UIImage(systemName: isInWatchlist ? "minus.circle" : "plus.circle")
        ) { [weak self] _ in
          self?.onMenuAction(["action": "toggleWatchlist"])
        }
      )
    }

    if hasToggleFav {
      topActions.append(
        UIAction(
          title: isFav ? "Убрать из избранного" : "В избранное",
          image: UIImage(systemName: isFav ? "heart.slash" : "heart")
        ) { [weak self] _ in
          self?.onMenuAction(["action": "toggleFav"])
        }
      )
    }

    topActions.append(
      UIAction(
        title: "Поделиться",
        image: UIImage(systemName: "square.and.arrow.up")
      ) { [weak self] _ in
        self?.onMenuAction(["action": "share"])
      }
    )

    if hasRemoveFromLibrary {
      let removeAction = UIAction(
        title: "Убрать из медиатеки",
        image: UIImage(systemName: "trash"),
        attributes: .destructive
      ) { [weak self] _ in
        self?.onMenuAction(["action": "remove"])
      }
      let destructiveGroup = UIMenu(title: "", options: .displayInline, children: [removeAction])
      topActions.append(destructiveGroup)
    }

    return UIMenu(title: "", children: topActions)
  }
}
