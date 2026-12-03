import AVFoundation
import CallKit
import Foundation
import Intents
import PushKit

public final class EmpinVoipManager: NSObject, PKPushRegistryDelegate, CXProviderDelegate, CXCallObserverDelegate {
  public static let shared = EmpinVoipManager()
  public static let callEventNotification = Notification.Name("EmpinVoipCallEvent")
  public static let tokenEventNotification = Notification.Name("EmpinVoipTokenEvent")

  private static let tokenStorageKey = "EmpinVoipToken"
  private static let eventsStorageKey = "EmpinVoipPendingEvents"
  private static let enabledStorageKey = "EmpinVoipEnabled"
  private static let callTimeout: TimeInterval = 45
  // Одновременно звонков приложения: идущий и удержанный. Третий получает «занято»
  private static let maximumCalls = 2
  // Метка сервера у номера сотрудника в журнале «Недавние» — тот же префикс, что у каналов Pusher нового сервера
  private static let recentsPrefix = "pro-"

  private let lock = NSLock()
  private var registry: PKPushRegistry?
  private var provider: CXProvider?
  private var callsById: [String: CallRecord] = [:]
  private var callsByUUID: [UUID: CallRecord] = [:]
  private var timeoutTasks: [UUID: DispatchWorkItem] = [:]
  private var hasStarted = false
  private let callObserver = CXCallObserver()
  private let callController = CXCallController()

  public var voipToken: String? {
    UserDefaults.standard.string(forKey: Self.tokenStorageKey)
  }

  private override init() {
    super.init()
  }

  public func start() {
    if !Thread.isMainThread {
      DispatchQueue.main.async { [weak self] in
        self?.start()
      }
      return
    }

    guard !hasStarted else {
      return
    }
    hasStarted = true

    let configuration = CXProviderConfiguration(localizedName: "Эмпин PRO")
    configuration.supportsVideo = false
    // Два звонка приложения сразу: один на удержании, второй идёт (как в WhatsApp и Telegram).
    // Каждый — в своей группе: объединения в конференцию нет
    configuration.maximumCallGroups = Self.maximumCalls
    configuration.maximumCallsPerCallGroup = 1
    configuration.supportedHandleTypes = [.generic]
    // Звонки приложения — в журнале «Недавние» телефона, как у Telegram и WhatsApp
    configuration.includesCallsInRecents = true

    let provider = CXProvider(configuration: configuration)
    provider.setDelegate(self, queue: .main)
    self.provider = provider
    // Окончание любого звонка телефона (сотовая связь, другой мессенджер, наш второй) — повод вернуть
    // удержанный разговор
    callObserver.setDelegate(self, queue: .main)

    let registry = PKPushRegistry(queue: .main)
    registry.delegate = self
    registry.desiredPushTypes = isEnabled ? [.voIP] : []
    self.registry = registry
  }

  public func setEnabled(_ enabled: Bool) {
    start()
    UserDefaults.standard.set(enabled, forKey: Self.enabledStorageKey)
    registry?.desiredPushTypes = enabled ? [.voIP] : []

    if !enabled {
      Array(callsById.values).forEach { record in
        provider?.reportCall(with: record.uuid, endedAt: Date(), reason: .failed)
        cleanupCall(record)
      }
      // Новый пользователь на этом телефоне не должен получить события прежнего аккаунта.
      lock.lock()
      savePendingEventsLocked([])
      lock.unlock()
    }
  }

  public func pendingEvents() -> [[String: Any]] {
    lock.lock()
    defer { lock.unlock() }
    return loadPendingEventsLocked()
  }

  public func acknowledgeEvent(_ eventId: String) {
    lock.lock()
    defer { lock.unlock() }
    let events = loadPendingEventsLocked().filter { ($0["eventId"] as? String) != eventId }
    savePendingEventsLocked(events)
  }

  /// Исходящий звонок из приложения — системному CallKit: строка в журнале «Недавние»,
  /// зелёная плашка звонка, завершение с экрана блокировки. Аудиосессию активирует CallKit.
  public func startOutgoingCall(callId: String, calleeId: String, calleeName: String) {
    start()
    guard let provider, callsById[callId] == nil else {
      return
    }

    let uuid = UUID()
    let record = CallRecord(
      callId: callId,
      uuid: uuid,
      callerId: calleeId,
      callerName: calleeName,
      callerAvatar: nil,
      answered: true
    )
    callsById[callId] = record
    callsByUUID[uuid] = record

    let handle = Self.recentsHandle(staffId: calleeId, callId: callId)
    let action = CXStartCallAction(call: uuid, handle: handle)
    action.isVideo = false

    callController.request(CXTransaction(action: action)) { [weak self] error in
      DispatchQueue.main.async {
        guard let self else {
          return
        }
        if error != nil {
          self.cleanupCall(record)
          return
        }
        // Имя собеседника — в системном интерфейсе и журнале вызовов
        let update = CXCallUpdate()
        update.remoteHandle = handle
        update.localizedCallerName = calleeName
        update.hasVideo = false
        update.supportsDTMF = false
        // Удержание: при звонке по сотовой связи или из другого мессенджера iPhone предлагает
        // «Удержать и ответить», а не только «Завершить и ответить»
        update.supportsHolding = true
        update.supportsGrouping = false
        update.supportsUngrouping = false
        provider.reportCall(with: uuid, updated: update)
      }
    }
  }

  /// Собеседник ответил: CallKit начинает отсчёт длительности (она попадёт в журнал)
  public func reportOutgoingConnected(callId: String) {
    guard let record = callsById[callId] else {
      return
    }
    provider?.reportOutgoingCall(with: record.uuid, connectedAt: Date())
  }

  /// Нажатие на звонок приложения в журнале «Недавние» (или «Позвонить» в контакте): iOS открывает
  /// приложение с INStartCallIntent. В журнал записан номер сотрудника с меткой сервера (CXHandle звонка) —
  /// JS набирает его, как кнопка «Позвонить» в приложении.
  public func handleUserActivity(_ activity: NSUserActivity) -> Bool {
    guard let intent = activity.interaction?.intent else {
      return false
    }

    let person: INPerson?
    if let startCall = intent as? INStartCallIntent {
      person = startCall.contacts?.first
    } else if let startAudioCall = intent as? INStartAudioCallIntent {
      person = startAudioCall.contacts?.first
    } else {
      return false
    }

    // Запись без метки сделана до перехода на новый сервер: там у сотрудников другие номера — не набираем
    guard
      let value = person?.personHandle?.value, value.hasPrefix(Self.recentsPrefix),
      let staffNumber = Int(value.dropFirst(Self.recentsPrefix.count)), staffNumber > 0
    else {
      return false
    }
    let staffId = String(staffNumber)

    var event: [String: Any] = [
      "eventId": UUID().uuidString,
      "type": "redial",
      "callId": "redial-\(staffId)-\(Int(Date().timeIntervalSince1970))",
      "callUUID": UUID().uuidString,
      "callerId": staffId,
      "callerName": person?.displayName ?? "",
      "createdAt": Date().timeIntervalSince1970 * 1000
    ]
    if event["callerName"] as? String == "" {
      event["callerName"] = "Сотрудник"
    }

    lock.lock()
    var events = loadPendingEventsLocked()
    events.append(event)
    savePendingEventsLocked(events)
    lock.unlock()

    NotificationCenter.default.post(name: Self.callEventNotification, object: nil, userInfo: event)
    return true
  }

  public func endCall(callId: String, reason: String) {
    guard let record = callsById[callId] else {
      return
    }

    let endReason: CXCallEndedReason
    switch reason {
    case "failed":
      endReason = .failed
    case "unanswered", "timeout":
      endReason = .unanswered
    case "declined":
      endReason = .declinedElsewhere
    case "answeredElsewhere":
      endReason = .answeredElsewhere
    default:
      endReason = .remoteEnded
    }

    provider?.reportCall(with: record.uuid, endedAt: Date(), reason: endReason)
    cleanupCall(record)
  }

  public func handleRemoteNotification(_ userInfo: [AnyHashable: Any]) -> Bool {
    guard
      let data = normalizedNotificationData(userInfo),
      let type = stringValue(data["type"]),
      type == "call_cancelled" || type == "call_ended" || type == "call_answered_elsewhere",
      let callId = stringValue(data["call_id"]),
      let record = callsById[callId]
    else {
      return false
    }

    let answeredElsewhere = type == "call_answered_elsewhere"
    if answeredElsewhere && record.answered { return true }
    // Сервер уже знает о завершении: JS только сбрасывает экран и выходит из канала
    enqueueEvent(type: answeredElsewhere ? "answeredElsewhere" : "remoteEnded", record: record)
    provider?.reportCall(with: record.uuid, endedAt: Date(), reason: answeredElsewhere ? .answeredElsewhere : .remoteEnded)
    cleanupCall(record)
    return true
  }

  public func pushRegistry(
    _ registry: PKPushRegistry,
    didUpdate pushCredentials: PKPushCredentials,
    for type: PKPushType
  ) {
    guard type == .voIP else {
      return
    }

    let token = pushCredentials.token.map { String(format: "%02x", $0) }.joined()
    UserDefaults.standard.set(token, forKey: Self.tokenStorageKey)
    NotificationCenter.default.post(
      name: Self.tokenEventNotification,
      object: nil,
      userInfo: ["token": token]
    )
  }

  public func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
    guard type == .voIP else {
      return
    }

    UserDefaults.standard.removeObject(forKey: Self.tokenStorageKey)
    NotificationCenter.default.post(
      name: Self.tokenEventNotification,
      object: nil,
      userInfo: ["token": NSNull()]
    )
  }

  public func pushRegistry(
    _ registry: PKPushRegistry,
    didReceiveIncomingPushWith payload: PKPushPayload,
    for type: PKPushType,
    completion: @escaping () -> Void
  ) {
    guard type == .voIP else {
      completion()
      return
    }

    let data = payload.dictionaryPayload
    guard let callId = stringValue(data["call_id"]), !callId.isEmpty else {
      reportAndEndInvalidCall(completion: completion)
      return
    }

    if let existing = callsById[callId] {
      // Повтор push того же звонка. PushKit требует сообщать в CallKit о каждом VoIP-push,
      // иначе iOS завершит приложение; CallKit ответит callUUIDAlreadyExists, звонок не изменится.
      guard let provider else {
        completion()
        return
      }
      provider.reportNewIncomingCall(with: existing.uuid, update: CXCallUpdate()) { _ in
        completion()
      }
      return
    }

    // expires_at с часами телефона не сверяем: они могут спешить, а поздний VoIP APNs не доставит (apns-expiration 0)
    let callUUID = UUID(uuidString: stringValue(data["call_uuid"]) ?? "") ?? UUID()
    let callerName = stringValue(data["caller_name"]) ?? "Неизвестный"
    let callerId = stringValue(data["caller_id"])
    let callerAvatar = stringValue(data["caller_avatar"])
    let record = CallRecord(
      callId: callId,
      uuid: callUUID,
      callerId: callerId,
      callerName: callerName,
      callerAvatar: callerAvatar,
      answered: false
    )

    let update = CXCallUpdate()
    update.remoteHandle = Self.recentsHandle(staffId: callerId, callId: callId)
    update.localizedCallerName = callerName
    update.hasVideo = false
    update.supportsDTMF = false
    update.supportsHolding = true
    update.supportsGrouping = false
    update.supportsUngrouping = false

    guard let provider else {
      completion()
      return
    }

    if liveCallCount() >= Self.maximumCalls {
      // Уже идёт разговор и ещё один на удержании. Третий входящий всё равно нужно показать CallKit
      // (требование PushKit) — показываем, сразу завершаем, а JS сообщает серверу, что абонент занят.
      // Второй входящий во время разговора показывается как обычно: iPhone предложит
      // «Удержать и ответить», «Завершить и ответить» или «Отклонить».
      provider.reportNewIncomingCall(with: callUUID, update: update) { [weak self] error in
        if error == nil {
          provider.reportCall(with: callUUID, endedAt: Date(), reason: .unanswered)
        }
        if let self, self.isEnabled {
          self.enqueueEvent(type: "busy", record: record)
        }
        completion()
      }
      return
    }

    callsById[callId] = record
    callsByUUID[callUUID] = record

    provider.reportNewIncomingCall(with: callUUID, update: update) { [weak self] error in
      defer { completion() }

      guard let self else {
        return
      }

      if error != nil {
        self.cleanupCall(record)
        return
      }

      guard self.isEnabled else {
        provider.reportCall(with: record.uuid, endedAt: Date(), reason: .failed)
        self.cleanupCall(record)
        return
      }

      self.enqueueEvent(type: "incoming", record: record)
      self.scheduleTimeout(for: record)
    }
  }

  public func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
    guard var record = callsByUUID[action.callUUID] else {
      action.fail()
      return
    }

    record.answered = true
    callsById[record.callId] = record
    callsByUUID[record.uuid] = record
    cancelTimeout(for: record.uuid)
    enqueueEvent(type: "answer", record: record)
    action.fulfill()
  }

  public func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
    // Исходящий из приложения: соединение уже идёт через Agora
    provider.reportOutgoingCall(with: action.callUUID, startedConnectingAt: Date())
    action.fulfill()
  }

  public func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
    guard let record = callsByUUID[action.callUUID] else {
      action.fulfill()
      return
    }

    enqueueEvent(type: record.answered ? "end" : "reject", record: record)
    cleanupCall(record)
    action.fulfill()
  }

  /// Удержание: «Удержать и ответить» на звонок по сотовой связи, из другого мессенджера или на наш второй,
  /// кнопка удержания на системном экране, переключение между двумя звонками. JS глушит или возвращает звук
  /// разговора и сообщает собеседнику
  public func provider(_ provider: CXProvider, perform action: CXSetHeldCallAction) {
    guard var record = callsByUUID[action.callUUID] else {
      action.fail()
      return
    }

    record.held = action.isOnHold
    callsById[record.callId] = record
    callsByUUID[record.uuid] = record
    enqueueEvent(type: action.isOnHold ? "hold" : "unhold", record: record)
    action.fulfill()
  }

  public func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
    // Голосовой звонок начинается в слуховом динамике, громкую связь включает пользователь
    var options: AVAudioSession.CategoryOptions = []
    #if compiler(>=6.2)
    options.insert(.allowBluetoothHFP)
    #else
    options.insert(.allowBluetooth)
    #endif
    try? audioSession.setCategory(.playAndRecord, mode: .voiceChat, options: options)
    try? audioSession.setActive(true)
    // Звук вернулся после удержания (закончился звонок по сотовой связи): JS перезапускает звук разговора —
    // сама iOS об окончании прерывания сообщает не всегда
    if let active = callsById.values.first(where: { $0.answered && !$0.held }) {
      enqueueEvent(type: "audioActivated", record: active)
    }
  }

  /// Запрос удержания или возврата из приложения: кнопка «Продолжить разговор», возврат к удержанному звонку
  public func setHeld(callId: String, onHold: Bool) {
    guard let record = callsById[callId], record.held != onHold else {
      return
    }
    let action = CXSetHeldCallAction(call: record.uuid, onHold: onHold)
    callController.request(CXTransaction(action: action)) { _ in }
  }

  /// Закончился звонок (сотовый, другого мессенджера или наш): если других активных звонков на телефоне нет,
  /// удержанный разговор приложения продолжается сам, как в WhatsApp. Сама iOS делает это не всегда —
  /// например, если трубку положил собеседник по сотовой связи
  public func callObserver(_ callObserver: CXCallObserver, callChanged call: CXCall) {
    guard call.hasEnded else {
      return
    }
    let othersActive = callObserver.calls.contains { !$0.hasEnded && !$0.isOnHold && $0.uuid != call.uuid }
    guard !othersActive,
          let held = callsById.values.first(where: { $0.held && $0.answered && $0.uuid != call.uuid })
    else {
      return
    }
    setHeld(callId: held.callId, onHold: false)
  }

  public func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
    try? audioSession.setActive(false, options: [.notifyOthersOnDeactivation])
  }

  public func providerDidReset(_ provider: CXProvider) {
    timeoutTasks.values.forEach { $0.cancel() }
    timeoutTasks.removeAll()
    callsById.removeAll()
    callsByUUID.removeAll()
  }

  /// Сколько звонков приложения CallKit ещё показывает. Записи о звонках, которых в CallKit уже нет
  /// (например, завершённых системой), удаляются, чтобы не блокировать новые вызовы.
  private func liveCallCount() -> Int {
    let liveUUIDs = Set(callObserver.calls.filter { !$0.hasEnded }.map { $0.uuid })
    // Только что сообщённый звонок может ещё не появиться в CallKit — свежие записи не трогаем
    for record in Array(callsById.values)
    where !liveUUIDs.contains(record.uuid) && Date().timeIntervalSince(record.reportedAt) > 10 {
      cleanupCall(record)
    }
    return callsById.count
  }

  /// Строка журнала «Недавние»: номер сотрудника с меткой сервера (по нему перезвон), без номера — метка звонка без числа
  private static func recentsHandle(staffId: String?, callId: String) -> CXHandle {
    guard let staffId, Int(staffId) != nil else {
      return CXHandle(type: .generic, value: "call-\(callId)")
    }
    return CXHandle(type: .generic, value: recentsPrefix + staffId)
  }

  /// VoIP-push без данных звонка всё равно нужно показать CallKit (требование PushKit) — показываем и сразу закрываем.
  private func reportAndEndInvalidCall(completion: @escaping () -> Void) {
    guard let provider else {
      completion()
      return
    }

    let uuid = UUID()
    let update = CXCallUpdate()
    update.localizedCallerName = "ЭМПИН"
    provider.reportNewIncomingCall(with: uuid, update: update) { error in
      if error == nil {
        provider.reportCall(with: uuid, endedAt: Date(), reason: .failed)
      }
      completion()
    }
  }

  private func scheduleTimeout(for record: CallRecord) {
    let task = DispatchWorkItem { [weak self] in
      guard let self, let current = self.callsByUUID[record.uuid], !current.answered else {
        return
      }

      self.provider?.reportCall(with: current.uuid, endedAt: Date(), reason: .unanswered)
      self.enqueueEvent(type: "timeout", record: current)
      self.cleanupCall(current)
    }

    timeoutTasks[record.uuid] = task
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.callTimeout, execute: task)
  }

  private func cancelTimeout(for uuid: UUID) {
    timeoutTasks.removeValue(forKey: uuid)?.cancel()
  }

  private func cleanupCall(_ record: CallRecord) {
    cancelTimeout(for: record.uuid)
    callsById.removeValue(forKey: record.callId)
    callsByUUID.removeValue(forKey: record.uuid)
  }

  private func enqueueEvent(type: String, record: CallRecord) {
    var event: [String: Any] = [
      "eventId": UUID().uuidString,
      "type": type,
      "callId": record.callId,
      "callUUID": record.uuid.uuidString,
      "callerName": record.callerName,
      "createdAt": Date().timeIntervalSince1970 * 1000
    ]

    if let callerId = record.callerId {
      event["callerId"] = callerId
    }
    if let callerAvatar = record.callerAvatar {
      event["callerAvatar"] = callerAvatar
    }

    lock.lock()
    var events = loadPendingEventsLocked()
    events.append(event)
    savePendingEventsLocked(events)
    lock.unlock()

    NotificationCenter.default.post(
      name: Self.callEventNotification,
      object: nil,
      userInfo: event
    )
  }

  private func loadPendingEventsLocked() -> [[String: Any]] {
    guard
      let data = UserDefaults.standard.data(forKey: Self.eventsStorageKey),
      let events = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]]
    else {
      return []
    }
    return events
  }

  private func savePendingEventsLocked(_ events: [[String: Any]]) {
    guard let data = try? JSONSerialization.data(withJSONObject: events) else {
      return
    }
    UserDefaults.standard.set(data, forKey: Self.eventsStorageKey)
  }

  private func normalizedNotificationData(_ userInfo: [AnyHashable: Any]) -> [String: Any]? {
    let data = userInfo.reduce(into: [String: Any]()) { result, pair in
      if let key = pair.key as? String {
        result[key] = pair.value
      }
    }

    return normalizedNotificationDictionary(data)
  }

  private func normalizedNotificationDictionary(_ data: [String: Any]) -> [String: Any]? {
    if stringValue(data["type"]) != nil {
      return data
    }

    for key in ["data", "body"] {
      if
        let nestedData = data[key] as? [String: Any],
        let normalizedData = normalizedNotificationDictionary(nestedData)
      {
        return normalizedData
      }
    }

    for key in ["body", "dataString"] {
      guard
        let json = data[key] as? String,
        let jsonData = json.data(using: .utf8),
        let decoded = try? JSONSerialization.jsonObject(with: jsonData) as? [String: Any]
      else {
        continue
      }
      if let normalizedData = normalizedNotificationDictionary(decoded) {
        return normalizedData
      }
    }

    return nil
  }

  private var isEnabled: Bool {
    UserDefaults.standard.bool(forKey: Self.enabledStorageKey)
  }

  private func stringValue(_ value: Any?) -> String? {
    switch value {
    case let value as String:
      return value
    case let value as NSNumber:
      return value.stringValue
    default:
      return nil
    }
  }
}

private struct CallRecord {
  let callId: String
  let uuid: UUID
  let callerId: String?
  let callerName: String
  let callerAvatar: String?
  var answered: Bool
  // На удержании в CallKit
  var held = false
  let reportedAt = Date()
}
