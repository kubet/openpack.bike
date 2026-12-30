import Foundation
import HealthKit
import Combine

final class HeartSession: NSObject, ObservableObject, HKWorkoutSessionDelegate, HKLiveWorkoutBuilderDelegate {
    @Published private(set) var bpm: Int?
    @Published private(set) var sampleAt: Date?
    @Published private(set) var running = false
    @Published private(set) var busy = false
    @Published private(set) var status = "Start when you’re ready"
    let link = HeartLink()
    private let store = HKHealthStore()
    private let heartType = HKQuantityType.quantityType(forIdentifier: .heartRate)!
    private var session: HKWorkoutSession?
    private var builder: HKLiveWorkoutBuilder?
    private var generation = 0

    override init() {
        super.init()
        link.onFailure = { [weak self] message in self?.stop(message: message) }
    }

    func start() {
        guard !running, !busy else { return }
        guard HKHealthStore.isHealthDataAvailable() else { status = "Health data unavailable"; return }
        generation += 1
        let owner = generation
        busy = true
        status = "Allow heart-rate access"
        store.requestAuthorization(toShare: [HKObjectType.workoutType()], read: [heartType]) { [weak self] success, error in
            DispatchQueue.main.async {
                guard let self, self.generation == owner else { return }
                guard success else { self.busy = false; self.status = error?.localizedDescription ?? "Health setup did not finish"; return }
                self.begin()
            }
        }
    }

    private func begin() {
        let configuration = HKWorkoutConfiguration()
        configuration.activityType = .cycling
        configuration.locationType = .indoor
        do {
            let session = try HKWorkoutSession(healthStore: store, configuration: configuration)
            let builder = session.associatedWorkoutBuilder()
            builder.dataSource = HKLiveWorkoutDataSource(healthStore: store, workoutConfiguration: configuration)
            builder.delegate = self
            session.delegate = self
            self.session = session
            self.builder = builder
            bpm = nil
            sampleAt = nil
            running = true
            status = "Measuring heart rate…"
            let date = Date()
            session.startActivity(with: date)
            builder.beginCollection(withStart: date) { [weak self] success, error in
                DispatchQueue.main.async {
                    guard let self, self.builder === builder else { return }
                    guard success else {
                        self.stop(message: error?.localizedDescription ?? "Could not start measurement")
                        return
                    }
                    self.busy = false
                    self.link.start()
                    if let bpm = self.bpm, let date = self.sampleAt { self.link.send(bpm: bpm, date: date) }
                }
            }
        } catch { busy = false; status = error.localizedDescription }
    }

    func stop(message: String = "Stopped") {
        generation += 1
        link.stop()
        let oldSession = session
        let oldBuilder = builder
        session = nil
        builder = nil
        running = false
        busy = false
        bpm = nil
        sampleAt = nil
        status = message
        oldSession?.end()
        oldBuilder?.endCollection(withEnd: Date()) { _, _ in oldBuilder?.discardWorkout() }
    }

    func workoutBuilder(_ workoutBuilder: HKLiveWorkoutBuilder, didCollectDataOf collectedTypes: Set<HKSampleType>) {
        guard collectedTypes.contains(heartType), let statistics = workoutBuilder.statistics(for: heartType),
              let quantity = statistics.mostRecentQuantity(),
              let date = statistics.mostRecentQuantityDateInterval()?.end else { return }
        let value = quantity.doubleValue(for: HKUnit.count().unitDivided(by: .minute()))
        guard value.isFinite, value >= 1, value <= 250, HeartWire.isFresh(date) else { return }
        DispatchQueue.main.async { [weak self] in
            guard let self, self.running, self.builder === workoutBuilder,
                  HeartWire.isFresh(date), self.sampleAt.map({ date > $0 }) ?? true else { return }
            let bpm = Int(value.rounded())
            self.bpm = bpm
            self.sampleAt = date
            self.status = "Live heart rate"
            self.link.send(bpm: bpm, date: date)
        }
    }

    func workoutBuilderDidCollectEvent(_ workoutBuilder: HKLiveWorkoutBuilder) {}

    func workoutSession(_ workoutSession: HKWorkoutSession, didChangeTo toState: HKWorkoutSessionState,
                        from fromState: HKWorkoutSessionState, date: Date) {
        if toState == .ended || toState == .stopped {
            DispatchQueue.main.async { [weak self] in
                guard let self, self.session === workoutSession else { return }
                self.stop()
            }
        }
    }

    func workoutSession(_ workoutSession: HKWorkoutSession, didFailWithError error: Error) {
        DispatchQueue.main.async { [weak self] in
            guard let self, self.session === workoutSession else { return }
            self.stop(message: error.localizedDescription)
        }
    }
}
