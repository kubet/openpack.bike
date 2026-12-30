import SwiftUI

@main
struct WatchHRApp: App {
    var body: some Scene { WindowGroup { HeartView() } }
}

struct HeartView: View {
    @StateObject private var heart = HeartSession()
    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { _ in
            // A HealthKit update can arrive between timeline ticks. Compare to
            // render time, not the previous tick (which would blank a new BPM).
            let fresh = heart.sampleAt.map { HeartWire.isFresh($0) } ?? false
            VStack(spacing: 8) {
                Label("Heart rate · BPM", systemImage: "heart.fill").font(.caption).foregroundStyle(.pink)
                Text(fresh ? heart.bpm.map(String.init) ?? "—" : "—")
                    .font(.system(size: 52, weight: .semibold, design: .rounded)).monospacedDigit()
                if heart.running { LinkStatus(link: heart.link, fresh: fresh) }
                else { Text(heart.status).font(.caption2).multilineTextAlignment(.center).lineLimit(3) }
                Button(heart.running ? "Stop" : "Start") {
                    if heart.running { heart.stop() } else { heart.start() }
                }
                .tint(heart.running ? .red : .green)
                .disabled(heart.busy && !heart.running)
            }
            .padding(.horizontal, 10)
        }
    }
}

struct LinkStatus: View {
    @ObservedObject var link: HeartLink
    let fresh: Bool
    var body: some View { Text(link.connected && !fresh ? "Waiting for heart rate…" : link.status).font(.caption2).foregroundStyle(.secondary).multilineTextAlignment(.center).lineLimit(2) }
}
