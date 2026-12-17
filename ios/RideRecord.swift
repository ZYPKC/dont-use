import SwiftUI

struct RideHistory: Decodable {
    struct Edit: Decodable {
        let at: Double
        let by, detail: String
    }
    let scheduledAt, enrouteAt, arrival, startedAt, endedAt: Double?
    let waitSeconds, travelSeconds: Int?
    let miles, gpsMiles: Double?
    let edits: [Edit]?
}

struct RideRecord: View {
    let from, to: String
    let stops: [String]
    let pickup: Double
    let history: RideHistory?

    private func location(_ label: String, _ address: String, _ symbol: String, _ tint: Color) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: symbol).foregroundStyle(tint).frame(width: 22)
            VStack(alignment: .leading, spacing: 4) {
                Text(label).font(.caption.bold()).foregroundStyle(tint)
                Text(address).font(.subheadline).fixedSize(horizontal: false, vertical: true)
            }
        }.padding(.vertical, 4)
    }
    private func stamp(_ ms: Double) -> String { Date(timeIntervalSince1970: ms/1000).rideStamp }
    private func elapsed(_ seconds: Int) -> String {
        let hours = seconds / 3600
        return (hours > 0 ? "\(hours) hr " : "") + "\(seconds/60%60) min \(seconds%60) sec"
    }
    @ViewBuilder private func row(_ title: String, _ time: Double?) -> some View {
        if let time { LabeledContent(title, value: stamp(time)).font(.subheadline) }
    }
    var body: some View {
        location("Start location", from, "circle.fill", .green)
        ForEach(stops.indices, id: \.self) { i in
            location("Stop \(i+1)", stops[i], "mappin.circle.fill", .brandGold)
        }
        location("End location", to, "flag.checkered", .brandGold)
        row("Booked", history?.scheduledAt)
        row("Scheduled pickup", pickup)
        row("Arrived", history?.arrival)
        if let wait = history?.waitSeconds { LabeledContent("Wait time", value: elapsed(wait)) }
        row("Ride started", history?.startedAt)
        if let travel = history?.travelSeconds { LabeledContent("Time in car", value: elapsed(travel)) }
        if let miles = history?.gpsMiles {
            LabeledContent("GPS distance", value: String(format: "%.2f mi", miles))
        }
        if let miles = history?.miles {
            LabeledContent("Estimated route", value: String(format: "%.2f mi", miles))
        }
        row("Ride ended", history?.endedAt)
        if let edits = history?.edits, !edits.isEmpty {
            DisclosureGroup("Changes (\(edits.count))") {
                ForEach(edits.indices.reversed(), id: \.self) { i in
                    let edit = edits[i]
                    VStack(alignment: .leading, spacing: 4) {
                        Text(edit.by+" · "+stamp(edit.at)).font(.caption.bold()).foregroundStyle(Color.brandGold)
                        Text(edit.detail).font(.subheadline)
                    }
                }
            }
        } else { Text("No changes recorded").font(.footnote).foregroundStyle(.secondary) }
    }
}

struct RouteEditor: View {
    struct Result: Decodable { let fare: Int }
    struct Share: Decodable { let link: String }
    let ride: Pickup
    @EnvironmentObject private var store: DispatchStore
    @Environment(\.dismiss) private var dismiss
    @State private var to: String
    @State private var stop = ""
    @State private var manual: Bool
    @State private var fare: String
    @State private var link: URL?
    @State private var problem = ""
    @State private var busy = false
    init(ride: Pickup) {
        self.ride = ride
        _to = State(initialValue: ride.to)
        _manual = State(initialValue: ride.overrideFare ?? (ride.originalPrice != nil))
        _fare = State(initialValue: String(format: "%.2f", Double(ride.fare)/100))
    }
    var body: some View {
        Form {
            Section("Route") {
                Text(ride.from).font(.subheadline)
                ForEach(ride.stops.indices, id: \.self) { i in Text("Stop \(i+1) · "+ride.stops[i]) }
                if ride.stops.count < 8 { AddressPicker(label: "Add a stop before drop-off", value: $stop) }
            }
            Section("Drop-off") { AddressPicker(label: "Drop-off address", value: $to) }
            Section("Fare") {
                Toggle("Override fare", isOn: $manual)
                if manual { TextField("Fare in dollars", text: $fare).keyboardType(.decimalPad) }
                else { Text("The fare updates automatically when you save.").font(.footnote) }
                if ride.paid { Text("The original payment stays on record. Settle any difference separately.").font(.footnote) }
                Button("Save Route") { Task { await save() } }
            }
            if !problem.isEmpty { Text(problem).foregroundStyle(.orange) }
            Section("Rider access") {
                if let link {
                    PaymentCode(value: link.absoluteString).frame(maxWidth: 260)
                    ShareLink(item: link) { Label("Share route editor", systemImage: "square.and.arrow.up") }
                    Text("Anyone with this link can edit this ride for 30 minutes or until it ends.").font(.footnote)
                } else {
                    Button("Show rider QR code") {
                        Task {
                            busy = true
                            defer { busy = false }
                            do {
                                let reply = try await store.dispatchRequest("shareRoute", ["trip":ride.id], as: Share.self)
                                link = URL(string: reply.link)
                            } catch { problem = error.localizedDescription }
                        }
                    }
                }
            }
        }.disabled(busy).navigationTitle("Edit route").navigationBarTitleDisplayMode(.inline)
    }
    private func save() async {
        busy = true
        defer { busy = false }
        var args: [String:Any] = ["trip":ride.id, "to":to, "stop":stop.trimmingCharacters(in:.whitespacesAndNewlines), "revision":ride.routeVersion ?? 0, "previous":ride.fare]
        if manual {
            guard let dollars = Double(fare), dollars >= 0.01, dollars <= 10000 else { problem = "Check the fare."; return }
            args["override"] = Int((dollars * 100).rounded())
        } else { args["override"] = NSNull() }
        do {
            _ = try await store.dispatchRequest("changeRoute", args, as: Result.self)
            await store.call("trips")
            dismiss()
        } catch { problem = error.localizedDescription }
    }
}

struct RideClock: View {
    let label: String
    let since: Double
    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { tick in
            let seconds = max(0, Int(tick.date.timeIntervalSince1970 - since/1000))
            let value = String(format: "%d:%02d:%02d", seconds/3600, seconds/60%60, seconds%60)
            Text(label+" "+value).font(.subheadline.bold().monospacedDigit())
                .lineLimit(1).minimumScaleFactor(0.72)
                .padding(.horizontal,12).frame(minHeight:44)
                .foregroundStyle(.white).background(Color.plum, in: Capsule())
        }
    }
}
