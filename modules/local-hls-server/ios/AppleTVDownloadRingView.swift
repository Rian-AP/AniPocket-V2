import ExpoModulesCore
import UIKit

/// 100% native Apple TV / App Store circular download progress ring (`UIButton` + `CAShapeLayer` + `UIMenu`):
/// - Indeterminate state (`queued` / `resolving`): sleek rotating open arc around dead-center stop square.
/// - Determinate state (`downloading`): smooth clockwise `strokeEnd` fill (`0.0 -> 1.0`) from 12 o'clock.
/// - Native UIKit `UIButton` with `showsMenuAsPrimaryAction` + `UIDeferredMenuElement` so tapping
///   triggers native iOS 27 Liquid Glass press highlight & native menu morph directly from the ring.
public final class AppleTVDownloadRingView: ExpoView {
  let onMenuAction = EventDispatcher()

  private let button = UIButton(type: .system)
  private let ringContainer = CALayer()
  private let trackLayer = CAShapeLayer()
  private let progressLayer = CAShapeLayer()
  private let stopSquareLayer = CALayer()

  private var currentProgress: CGFloat = 0.0
  private var isIndeterminate: Bool = false
  private var ringDiameter: CGFloat = 22.0
  private var accentColor: UIColor = UIColor(red: 10.0 / 255.0, green: 132.0 / 255.0, blue: 1.0, alpha: 1.0) // #0A84FF
  private var currentMenuTitle: String = "Загрузка"
  private var lastLayoutSize: CGSize = .zero

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    setupLayers()
    setupButton()
  }

  private func setupLayers() {
    backgroundColor = .clear
    clipsToBounds = false

    trackLayer.fillColor = UIColor.clear.cgColor
    trackLayer.strokeColor = UIColor.white.withAlphaComponent(0.24).cgColor
    trackLayer.lineWidth = 2.2
    trackLayer.lineCap = .round

    progressLayer.fillColor = UIColor.clear.cgColor
    progressLayer.strokeColor = accentColor.cgColor
    progressLayer.lineWidth = 2.2
    progressLayer.lineCap = .round
    progressLayer.strokeStart = 0.0
    progressLayer.strokeEnd = 0.0

    stopSquareLayer.backgroundColor = accentColor.cgColor
    stopSquareLayer.cornerRadius = 1.6

    ringContainer.addSublayer(trackLayer)
    ringContainer.addSublayer(progressLayer)
    layer.addSublayer(ringContainer)
    layer.addSublayer(stopSquareLayer)
  }

  private func setupButton() {
    button.backgroundColor = .clear
    button.showsMenuAsPrimaryAction = true
    button.menu = UIMenu(children: [
      UIDeferredMenuElement.uncached { [weak self] completion in
        guard let self else {
          completion([])
          return
        }
        let openAction = UIAction(
          title: "Открыть «Загрузки»",
          image: UIImage(systemName: "arrow.down.circle")
        ) { [weak self] _ in
          self?.onMenuAction(["action": "openDownloads"])
        }
        let pauseAction = UIAction(
          title: "Приостановить",
          image: UIImage(systemName: "pause.circle")
        ) { [weak self] _ in
          self?.onMenuAction(["action": "pause"])
        }
        let cancelAction = UIAction(
          title: "Отменить загрузки",
          image: UIImage(systemName: "xmark.circle"),
          attributes: .destructive
        ) { [weak self] _ in
          self?.onMenuAction(["action": "cancel"])
        }
        let header = UIMenu(
          title: self.currentMenuTitle,
          options: .displayInline,
          children: [openAction, pauseAction]
        )
        let destructive = UIMenu(
          title: "",
          options: .displayInline,
          children: [cancelAction]
        )
        completion([header, destructive])
      }
    ])
    addSubview(button)
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    button.frame = bounds

    guard bounds.width > 0 && bounds.height > 0 else { return }
    if lastLayoutSize == bounds.size { return }
    lastLayoutSize = bounds.size

    let center = CGPoint(x: bounds.midX, y: bounds.midY)
    let radius = max(6.0, (ringDiameter - 2.2) / 2.0)

    CATransaction.begin()
    CATransaction.setDisableActions(true)

    ringContainer.bounds = CGRect(x: 0, y: 0, width: ringDiameter, height: ringDiameter)
    ringContainer.position = center

    let localCenter = CGPoint(x: ringDiameter / 2.0, y: ringDiameter / 2.0)
    let circlePath = UIBezierPath(
      arcCenter: localCenter,
      radius: radius,
      startAngle: -CGFloat.pi / 2.0,
      endAngle: 1.5 * CGFloat.pi,
      clockwise: true
    )

    trackLayer.frame = ringContainer.bounds
    trackLayer.path = circlePath.cgPath

    progressLayer.frame = ringContainer.bounds
    progressLayer.path = circlePath.cgPath

    let sqSize: CGFloat = max(5.5, round(ringDiameter * 0.3))
    stopSquareLayer.bounds = CGRect(x: 0, y: 0, width: sqSize, height: sqSize)
    stopSquareLayer.position = center

    CATransaction.commit()
    syncAnimationState()
  }

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil {
      syncAnimationState()
    }
  }

  func setProgress(_ value: Double) {
    let clamped = CGFloat(max(0.0, min(1.0, value)))
    let prev = currentProgress
    currentProgress = clamped

    if !isIndeterminate {
      let target = max(0.04, clamped)
      let anim = CABasicAnimation(keyPath: "strokeEnd")
      anim.fromValue = progressLayer.presentation()?.strokeEnd ?? max(0.04, prev)
      anim.toValue = target
      anim.duration = 0.22
      anim.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
      progressLayer.strokeEnd = target
      progressLayer.add(anim, forKey: "progressStroke")
    }
  }

  func setIndeterminate(_ value: Bool) {
    guard isIndeterminate != value else { return }
    isIndeterminate = value
    syncAnimationState()
  }

  func setAccentColor(_ color: UIColor?) {
    let resolved = color ?? UIColor(red: 10.0 / 255.0, green: 132.0 / 255.0, blue: 1.0, alpha: 1.0)
    accentColor = resolved
    progressLayer.strokeColor = resolved.cgColor
    stopSquareLayer.backgroundColor = resolved.cgColor
  }

  func setRingSize(_ size: Double?) {
    let next = CGFloat(size ?? 22.0)
    guard abs(next - ringDiameter) > 0.1 else { return }
    ringDiameter = next
    lastLayoutSize = .zero
    setNeedsLayout()
  }

  func setMenuTitle(_ title: String) {
    currentMenuTitle = title
  }

  private func syncAnimationState() {
    if isIndeterminate {
      progressLayer.removeAnimation(forKey: "progressStroke")
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      progressLayer.strokeEnd = 0.72
      CATransaction.commit()

      if ringContainer.animation(forKey: "spinArc") == nil {
        let spin = CABasicAnimation(keyPath: "transform.rotation.z")
        spin.fromValue = 0.0
        spin.toValue = CGFloat.pi * 2.0
        spin.duration = 0.85
        spin.repeatCount = .infinity
        spin.isRemovedOnCompletion = false
        ringContainer.add(spin, forKey: "spinArc")
      }
    } else {
      ringContainer.removeAnimation(forKey: "spinArc")
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      progressLayer.strokeEnd = max(0.04, currentProgress)
      CATransaction.commit()
    }
  }
}
