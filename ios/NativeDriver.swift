import SwiftUI
import MessageUI
import MapKit
import CoreImage.CIFilterBuiltins

extension Color {
    static let brandGold=Color(red:0.97,green:0.83,blue:0.45)
    static let plum=Color(red:0.088,green:0.068,blue:0.11)
    static let panel=Color(red:0.155,green:0.124,blue:0.190)
}
extension View {
    func driverSurface()->some View {
        self.scrollContentBackground(.hidden)
            .background(LinearGradient(colors:[Color.panel,Color.plum,Color.plum],startPoint:.topLeading,endPoint:.bottomTrailing).ignoresSafeArea())
            .listRowBackground(Color.panel)
            .toolbarBackground(Color.plum,for:.navigationBar,.tabBar)
            .toolbarBackground(.visible,for:.navigationBar,.tabBar)
            .tint(Color.brandGold)
    }
}
struct RefundPanel: View {
    let id: String
    let refundable: Int
    let refunded: Int?
    let refundStatus: String?
    let pending: Int?
    @ObservedObject var store: DispatchStore
    var cash = false
    var external = false
    var afterRefund: (() async -> Void)? = nil
    @State private var reason = ""
    @State private var submitting = false
    @State private var amount = ""
    @State private var confirming = false
    @State private var requested = 0
    @State private var base = 0
    private func money(_ cents:Int) -> String {
        rideMoney(cents)
    }
    private var cents: Int {
        if let pending { return pending }
        let value = amount.replacingOccurrences(of:",",with:".")
        guard value.range(of:"^[0-9]{1,7}([.][0-9]{1,2})?$", options:.regularExpression) != nil,
              let number = Double(value) else {return 0}
        return Int((number * 100).rounded())
    }
    var body: some View {
        Section(cash ? "Cash payment" : external ? "External payment" : "Card payment") {
            if let total = refunded {
                LabeledContent("Refunds",value:money(total))
                Text(refundStatus ?? "").font(.caption)
            }
            if refundable > 0 {
                LabeledContent("Available to refund",value:money(refundable))
                if pending == nil {
                    TextField("Partial refund in dollars",text:$amount).keyboardType(.decimalPad)
                    TextField("Reason visible to rider (optional)",text:$reason)
                    Button(cash || external ? "Log full return" : "Refund remaining balance") { review(refundable) }
                }
                Button(pending == nil ? "Review partial refund" : "Resume refund") { review(cents) }
                    .disabled(cents <= 0 || cents > refundable)
            }
        }
        .disabled(submitting)
        .confirmationDialog(cash || external ? "Already returned "+money(requested)+" to the rider?" : "Refund "+money(requested)+" to the original card?",isPresented:$confirming,titleVisibility:.visible) {
            Button(cash || external ? "Record refund" : "Issue refund",role:.destructive) {
                Task {
                    submitting=true
                    await store.call("refund",["trip":id,"cents":requested,"base":base,"cashReturned":cash,"externalReturned":external,"reason":String(reason.prefix(160))])
                    await afterRefund?()
                    submitting=false
                    reason=""
                    amount = ""
                }
            }
        } message: { Text("The ride stays on the schedule.") }
    }
    private func review(_ value:Int) {
        base = refunded ?? 0
        requested = value
        confirming = true
    }
}
final class DriverNotifications:NSObject,UIApplicationDelegate {
    func application(_ application:UIApplication,didRegisterForRemoteNotificationsWithDeviceToken token:Data){
        DispatchStore.shared.pushDevice=token.map{String(format:"%02x",$0)}.joined()
    }
    func application(_ application:UIApplication,didFailToRegisterForRemoteNotificationsWithError error:Error){
        DispatchStore.shared.error="Push registration failed. "+error.localizedDescription
    }
}
@main
struct ZYPKCApp: App {
    @UIApplicationDelegateAdaptor(DriverNotifications.self) var notifications
    @StateObject var store=DispatchStore.shared
    @AppStorage("pickupBuffer") private var buffer=5
    @Environment(\.scenePhase) private var phase
    var body: some Scene {
        WindowGroup {
            Group {
                if store.connected {
                    TabView {
                        CarView().tabItem { Label("Drive",systemImage:"car.fill") }
                        Schedule().tabItem { Label("Schedule",systemImage:"calendar") }
                        PeopleView().tabItem { Label("Customers",systemImage:"person.2.fill") }
                        Options().tabItem { Label("Settings",systemImage:"gear") }
                    }
                } else { SignIn() }
            }.overlay {RidePreferenceAlert(store:store)}.environmentObject(store).preferredColorScheme(.dark).tint(Color.brandGold)
            .task { await store.loop() }
            .task(id:store.departureKey+String(buffer)){await store.watchDeparture()}
            .onChange(of:phase){_,scene in if scene == .active {store.presentIfReady()}}
            .fullScreenCover(item:$store.pickupScreen){item in
                NavigationStack {TripScreen(id:item.id,closeCover:{store.pickupScreen=nil})}
                    .overlay {RidePreferenceAlert(store:store)}
                    .environmentObject(store).preferredColorScheme(.dark).tint(Color.brandGold)
                    .overlay(alignment:.top){
                        if !store.error.isEmpty {
                            Button(store.error+" ×"){store.error=""}.padding().background(.red,in:Capsule()).foregroundStyle(.white)
                        }
                    }
            }
            .overlay(alignment:.top) {
                if !store.error.isEmpty {
                    Button {store.error=""} label:{ Text(store.error+"   ×").font(.callout).padding().background(.red,in:RoundedRectangle(cornerRadius:12)).foregroundStyle(.white) }
                }
            }
        }
    }
}
struct RidePreferenceAlert: View {
    @ObservedObject var store: DispatchStore
    @State private var accepting=false
    var body: some View {
        if !store.routeNotice.isEmpty {
            VStack(spacing:12){
                Label("Route updated",systemImage:"arrow.triangle.turn.up.right.diamond.fill").font(.title2.bold())
                Text(store.routeNotice).multilineTextAlignment(.center)
                Button("Dismiss"){store.routeNotice=""}.buttonStyle(.borderedProminent)
            }.padding(20).background(Color.plum,in:RoundedRectangle(cornerRadius:22)).padding()
                .accessibilityAddTraits(.isModal)
        } else if store.connected, let state=store.snapshot, let request=state.rideRequests?.first {
            ZStack {
                Color(red:0.09,green:0.065,blue:0.12).ignoresSafeArea()
                VStack(spacing:20) {
                    Spacer()
                    Text("Rider #\(request.num)").font(.headline).foregroundStyle(Color.brandGold)
                    Text(request.emoji).font(.system(size:76))
                    Text(request.title).font(.largeTitle.bold())
                    Text(request.detail).font(.title3)
                    Spacer()
                    Button {
                        accepting=true
                        Task {
                            var args:[String:Any]=["num":request.num,"epoch":state.epoch]
                            if let climateID=request.climateID {args["climateID"]=climateID}
                            await store.call("acceptRideType",args)
                            accepting=false
                        }
                    } label: {
                        Text(request.climateID == nil ? "Accept" : "Acknowledge").font(.headline).frame(maxWidth:.infinity).padding()
                            .background(Color.brandGold,in:RoundedRectangle(cornerRadius:16)).foregroundStyle(.black)
                    }.disabled(accepting)
                }.multilineTextAlignment(.center).foregroundStyle(.white).padding(24)
            }.accessibilityAddTraits(.isModal)
        }
    }
}
struct Cover: View {
    var body: some View {
        if let path=Bundle.main.path(forResource:"brent",ofType:"png"),let photo=UIImage(contentsOfFile:path) {
            Image(uiImage:photo).resizable().scaledToFit().clipShape(RoundedRectangle(cornerRadius:16))
        }
    }
}
struct SignIn: View {
    @EnvironmentObject var store:DispatchStore
    @State var code=""
    var body: some View {
        ScrollView {
            VStack(alignment:.leading,spacing:20) {
                Text("ZYPKC").font(.largeTitle.bold()).foregroundStyle(Color.brandGold)
                Cover()
                Text("Welcome, Brent.").font(.title.bold())
                SecureField("Driver access code",text:$code).textFieldStyle(.roundedBorder).textInputAutocapitalization(.never).autocorrectionDisabled()
                Button("Connect to zypkc.com"){Task{await store.connect(code)}}.buttonStyle(.borderedProminent).foregroundStyle(Color.plum).fontWeight(.semibold).disabled(store.busy)
                Text("Your code is saved in this iPhone’s Keychain.").foregroundStyle(.secondary)
            }.padding(24)
        }.background(Color.plum.ignoresSafeArea())
    }
}
struct CarView: View {
    @EnvironmentObject var store:DispatchStore
    @State private var searching=false
    @State private var conversation:Pickup?
    @State private var ending=false
    @State private var expectedRide:String?
    @State private var expectedSession=""
    private var current:Pickup? {store.trips.first{$0.status=="riding"}}
    private var pickup:Pickup? {store.trips.first{["arrived","on the way"].contains($0.status)}}
    private var unanswered:[Pickup] {
        store.trips.filter{$0.messages.last?.driver==false}.sorted{($0.messages.last?.time ?? 0)>($1.messages.last?.time ?? 0)}
    }
    private func hasRider(_ s:Snapshot)->Bool {current != nil || (s.service && !s.people.isEmpty)}
    var body:some View {
        NavigationStack {
            if let s=store.snapshot {
                ScrollView {
                    VStack(spacing:12){
                        if !unanswered.isEmpty {
                          ScrollView(.horizontal,showsIndicators:false){
                           HStack(spacing:8){
                            ForEach(unanswered){first in
                            Button {conversation=first} label:{
                                HStack {
                                    Image(systemName:"bubble.left.fill")
                                    VStack(alignment:.leading,spacing:3){
                                        Text("\(first.name) · Reply needed").font(.subheadline.bold())
                                        Text(first.messages.last?.text ?? "").font(.subheadline).foregroundStyle(.white).lineLimit(1)
                                    }
                                    Spacer()
                                    if unanswered.count>1 {Image(systemName:"arrow.left.and.right").accessibilityLabel("Swipe for more messages")}
                                    Image(systemName:"chevron.right")
                                }.padding(12).background(Color.brandGold.opacity(0.12),in:RoundedRectangle(cornerRadius:16))
                            }.containerRelativeFrame(.horizontal)
                            }
                           }.scrollTargetLayout()
                          }.scrollTargetBehavior(.viewAligned)
                        }
                        status(s)
                        if let ride=pickup ?? store.upcoming {
                            NavigationLink(destination:TripScreen(id:ride.id)){
                                HStack {
                                    VStack(alignment:.leading,spacing:3){
                                        Label(pickup==nil ? "Next ride" : "Pickup",systemImage:"clock").foregroundStyle(.secondary)
                                        if pickup==nil,store.departureID==ride.id {
                                            TimelineView(.periodic(from:.now,by:10)){clock in
                                                Text((store.departureDate ?? .distantFuture)<=clock.date ? "Leave now" : store.departureText)
                                                    .font(.subheadline.bold()).foregroundStyle(Color.brandGold)
                                            }
                                            if !store.alertWarning.isEmpty {Text(store.alertWarning).font(.caption)}
                                        }
                                    }.padding(.vertical,6)
                                    Spacer()
                                    Text(ride.date,style:.time).font(.headline.monospacedDigit())
                                    Image(systemName:"chevron.right").font(.caption).foregroundStyle(.secondary)
                                }.frame(minHeight:44).padding(.horizontal,14).background(Color.panel,in:RoundedRectangle(cornerRadius:14))
                            }.buttonStyle(.plain)
                        }
                        PlaybackSummary(state:s)
                        if hasRider(s) {riders(s)}
                    }.padding(.horizontal,16).padding(.vertical,8)
                }
                .safeAreaInset(edge:.bottom,spacing:0){
                    HStack(spacing:10){
                        Button {searching=true} label:{
                            Label("Search Music",systemImage:"magnifyingglass")
                                .frame(maxWidth:.infinity,minHeight:50)
                                .background(Color.panel,in:RoundedRectangle(cornerRadius:15))
                        }
                        NavigationLink(destination:RouteBuilder(walkUp:true)){
                            Label("Zyp Ride",systemImage:"car.fill").frame(maxWidth:.infinity,minHeight:50)
                                .foregroundStyle(Color.plum).background(Color.brandGold,in:RoundedRectangle(cornerRadius:15))
                        }.disabled(current != nil || pickup != nil).opacity(current != nil || pickup != nil ? 0.45 : 1)
                    }.font(.subheadline.bold()).lineLimit(1).minimumScaleFactor(0.8)
                        .padding(.horizontal,16).padding(.vertical,10).background(Color.plum)
                }
                .driverSurface().toolbar(.hidden,for:.navigationBar)
                .sheet(item:$conversation){ride in DriveReply(id:ride.id)}
                .fullScreenCover(isPresented:$searching){SearchScreen().overlay {RidePreferenceAlert(store:store)}}
                .confirmationDialog("End this ride and disconnect its passengers?",isPresented:$ending,titleVisibility:.visible){
                    Button("End Ride",role:.destructive){
                        guard let state=store.snapshot,hasRider(state),state.epoch==expectedSession,current?.id==expectedRide else{return}
                        let ride=expectedRide,session=expectedSession
                        Task {await store.endRide(ride,session:session)}
                    }
                }
            }
        }
    }
    private func status(_ s:Snapshot)->some View {
        HStack(spacing:10) {
            HStack(spacing:0){
                Text("ZYP").foregroundStyle(.white)
                Text("KC").foregroundStyle(Color.brandGold)
            }.font(.system(size:22,weight:.black,design:.rounded))
            Circle().fill(s.service ? Color.green:Color.gray).frame(width:8,height:8)
            Text(s.service ? "On duty":"Off duty").font(.subheadline.weight(.medium))
            Spacer()
            if hasRider(s) {
                Button("End Ride"){
                    expectedRide=current?.id
                    expectedSession=s.epoch
                    ending=true
                }.buttonStyle(.borderedProminent).foregroundStyle(Color.plum)
            } else if !s.service {
                Button("Start Service"){Task{await store.call("service")}}
                    .buttonStyle(.borderedProminent).foregroundStyle(Color.plum)
            }
        }.frame(minHeight:44).lineLimit(1).minimumScaleFactor(0.8)
    }
    private func riders(_ s:Snapshot)->some View {
        VStack(alignment:.leading,spacing:6){
            Text("Current riders").font(.subheadline.bold()).foregroundStyle(.secondary)
            ScrollView(.horizontal,showsIndicators:false){
                HStack{
                    if let ride=current {
                        NavigationLink(destination:TripScreen(id:ride.id)){Label(ride.name,systemImage:"person.fill")}
                    }
                    ForEach(s.people,id:\.self){n in
                        if current?.direct != false || n != s.people.first {
                            Label("Rider \(n)",systemImage:"person.fill")
                        }
                    }
                }.font(.subheadline.weight(.medium)).frame(minHeight:38)
            }
        }.frame(maxWidth:.infinity,alignment:.leading)
    }
}

struct DriveReply:View {
    @EnvironmentObject var store:DispatchStore
    @Environment(\.dismiss) private var dismiss
    let id:String
    @State private var reply=""
    @State private var sending=false
    private var ride:Pickup? {store.trips.first{$0.id==id}}
    var body:some View {
        NavigationStack {
            List {
                ForEach(Array((ride?.messages ?? []).enumerated()),id:\.offset){entry in
                    VStack(alignment:.leading,spacing:4){
                        Text(entry.element.driver ? "You" : ride?.name ?? "Rider").font(.caption.bold()).foregroundStyle(Color.brandGold)
                        Text(entry.element.text)
                    }
                }
                if !store.error.isEmpty {Text(store.error).foregroundStyle(.red)}
            }.defaultScrollAnchor(.bottom).driverSurface()
            .safeAreaInset(edge:.bottom){
                HStack {
                    TextField("Reply",text:$reply,axis:.vertical).lineLimit(1...4).textFieldStyle(.roundedBorder)
                    Button("Send"){
                        sending=true
                        Task{
                            await store.call("message",["trip":id,"text":reply])
                            sending=false
                            if store.error.isEmpty {dismiss()}
                        }
                    }.disabled(sending || reply.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || reply.count>600)
                }.padding()
            }
            .navigationTitle(ride?.name ?? "Messages").navigationBarTitleDisplayMode(.inline)
            .toolbar{ToolbarItem(placement:.cancellationAction){Button("Close"){dismiss()}}}
        }
    }
}

struct PlaybackSummary:View {
    @EnvironmentObject var store:DispatchStore
    let state:Snapshot
    @State private var clearing:Snapshot?
    private func clear(_ snapshot:Snapshot,stop:Bool) {
        Task {await store.call("clearQueue",["epoch":snapshot.epoch,"qid":snapshot.now?.qid ?? "","tail":snapshot.queue.last?.qid ?? "","count":snapshot.queue.count,"stop":stop])}
    }
    @State private var blocking:Track?
    @State private var expanded=false
    var body:some View {
        VStack(alignment:.leading,spacing:10){
            Text("Now playing").font(.subheadline.bold()).foregroundStyle(Color.brandGold)
            if let t=state.now {
                HStack(spacing:12){
                    AlbumArt(track:t,size:60)
                    VStack(alignment:.leading,spacing:4){
                        Text(t.title).font(.headline).lineLimit(1)
                        Text(t.artist).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
                ProgressView(value:store.progress).tint(Color.brandGold)
                HStack(spacing:6){
                    Button {Task{await store.call("pause",["qid":t.qid ?? ""])}} label:{
                        Label(state.paused ? "Play":"Pause",systemImage:state.paused ? "play.fill":"pause.fill").frame(maxWidth:.infinity,minHeight:44)
                    }
                    Button {Task{await store.call("skip",["qid":t.qid ?? ""])}} label:{
                        Label("Skip",systemImage:"forward.end.fill").frame(maxWidth:.infinity,minHeight:44)
                    }
                    Button {blocking=t} label:{
                        Label("Block",systemImage:"nosign").frame(maxWidth:.infinity,minHeight:44)
                    }.foregroundStyle(.red)
                }.font(.subheadline.bold()).lineLimit(1).minimumScaleFactor(0.8)
            } else {
                Label("Nothing playing",systemImage:"waveform").font(.callout).foregroundStyle(.secondary).frame(minHeight:44)
            }
            if !store.musicNotice.isEmpty {Button(store.musicNotice){Task{await store.authorize()}}.font(.caption)}
            Divider()
            HStack {
                Text("Queue").font(.subheadline.bold())
                Spacer()
                if !state.queue.isEmpty || state.now != nil {
                    Button("Clear Queue",role:.destructive){clearing=state}
                        .font(.subheadline.bold()).frame(minHeight:44)
                        .confirmationDialog("Clear music?",isPresented:Binding(get:{clearing != nil},set:{if !$0 {clearing=nil}}),titleVisibility:.visible,presenting:clearing){snapshot in
                            Button("Stop and clear everything",role:.destructive){clear(snapshot,stop:true)}
                            if !snapshot.queue.isEmpty && snapshot.now != nil {
                                Button("Keep this song and clear the rest"){clear(snapshot,stop:false)}
                            }
                        }
                }
                if state.queue.count>3 {
                    Button(expanded ? "Show less":"Show all (\(state.queue.count))"){expanded.toggle()}.font(.subheadline)
                }
            }
            if state.queue.isEmpty {Text("No songs queued").font(.subheadline).foregroundStyle(.secondary)}
            ForEach(Array(state.queue.prefix(expanded ? state.queue.count : 3)),id:\.qid){track in
                HStack(spacing:10){
                    AlbumArt(track:track,size:38)
                    VStack(alignment:.leading,spacing:2){
                        Text(track.title).font(.subheadline.bold()).lineLimit(1)
                        Text(track.artist).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                    Spacer()
                    Button {Task{await store.call("remove",["qid":track.qid ?? ""])}} label:{
                        Image(systemName:"minus.circle").frame(width:44,height:44)
                    }.accessibilityLabel("Remove "+track.title)
                }
            }
        }.padding(14).background(Color.panel,in:RoundedRectangle(cornerRadius:20))
        .confirmationDialog("Permanently block this song?",isPresented:Binding(get:{blocking != nil},set:{if !$0 {blocking=nil}}),titleVisibility:.visible,presenting:blocking){track in
            Button("Block song",role:.destructive){Task{await store.call("blockSong",["qid":track.qid ?? ""])}}
        } message:{track in Text(track.title+" · "+track.artist)}
    }
}
struct SearchScreen: View {
    @EnvironmentObject var store:DispatchStore
    @Environment(\.dismiss) private var dismiss
    @State private var term=""
    var body:some View {
        NavigationStack {
            List {
                if store.snapshot?.service != true {Text("Start service on Drive before playing requests.")}
                if !store.error.isEmpty {Text(store.error).foregroundStyle(.red)}
                if store.snapshot?.people.isEmpty==false || store.trips.contains(where:{$0.status=="riding"}) {Text("Your selections play after this ride.").font(.subheadline)}
                MusicSearch(term:$term)
            }.scrollDismissesKeyboard(.immediately).driverSurface()
             .navigationTitle("Search Music").navigationBarTitleDisplayMode(.inline)
             .toolbar {ToolbarItem(placement:.confirmationAction){Button("Done"){dismiss()}}}
        }.preferredColorScheme(.dark).tint(Color.brandGold)
    }
}
struct MusicDesk:View {
    @EnvironmentObject var store:DispatchStore
    @State private var searching=false
    var body:some View {
        NavigationStack {
            List {
                Button {searching=true} label:{Label("Search Music",systemImage:"magnifyingglass")}
                if let s=store.snapshot,s.service {
                    if s.now != nil {Button("Retry audio"){store.retryAudio()}}
                    if !s.people.isEmpty {
                        Section("Connected passengers"){
                            Button(s.disabled ? "Enable passenger controls":"Disable passenger controls"){Task{await store.call("disable")}}
                            ForEach(s.people,id:\.self){n in
                                HStack{Text("Passenger \(n)");Spacer();Button("Disconnect",role:.destructive){Task{await store.call("kick",["num":n])}}.buttonStyle(.borderless)}
                            }
                        }
                    }
                    if !s.queue.isEmpty {
                        Section("Queue"){
                            ForEach(s.queue,id:\.qid){t in
                                HStack(spacing:12){
                                    AlbumArt(track:t,size:44)
                                    VStack(alignment:.leading){
                                        Text(t.title).font(.headline)
                                        Text(t.artist).font(.caption).foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    Menu {
                                        Button("Move up"){Task{await store.call("up",["qid":t.qid ?? ""])}}
                                        Button("Remove",role:.destructive){Task{await store.call("remove",["qid":t.qid ?? ""])}}
                                    } label:{Image(systemName:"ellipsis.circle").font(.title2)}
                                }
                            }
                        }
                    }
                }
            }.driverSurface().navigationTitle("Music").navigationBarTitleDisplayMode(.inline)
             .fullScreenCover(isPresented:$searching){SearchScreen().overlay {RidePreferenceAlert(store:store)}}
        }
    }
}
struct Schedule: View {
    @EnvironmentObject var store:DispatchStore
    @State private var day=Date()
    private var calendar:Calendar {
        var cal=Calendar(identifier:.gregorian)
        cal.timeZone=TimeZone(identifier:"America/Chicago")!
        return cal
    }
    private var month:Date {calendar.dateInterval(of:.month,for:day)!.start}
    private var offset:Int {calendar.component(.weekday,from:month)-1}
    private var days:Int {calendar.range(of:.day,in:.month,for:day)!.count}
    private var groups:[Date:[Pickup]] {
        Dictionary(grouping:store.trips){calendar.startOfDay(for:$0.date)}
    }
    private var requests:[Pickup] {store.trips.filter{$0.status=="pending"}}
    private var newTime:Date {
        if calendar.isDateInToday(day) {return Date().addingTimeInterval(3600)}
        return calendar.date(bySettingHour:9,minute:0,second:0,of:day) ?? day
    }
    private func shift(_ amount:Int) {
        day=calendar.date(byAdding:.month,value:amount,to:month) ?? day
    }
    var body:some View {
        NavigationStack {
            ScrollView {
                VStack(alignment:.leading,spacing:14){
                    HStack {
                        Text(month,format:.dateTime.month(.wide).year()).font(.title2.bold())
                        Spacer()
                        Button {shift(-1)} label:{Image(systemName:"chevron.left").frame(width:44,height:44)}.accessibilityLabel("Previous month")
                        Button {shift(1)} label:{Image(systemName:"chevron.right").frame(width:44,height:44)}.accessibilityLabel("Next month")
                    }
                    grid
                    if let pending=requests.first {
                        Button {day=pending.date} label:{
                            Label("Pending requests · "+String(requests.count),systemImage:"bell.fill").font(.subheadline.bold())
                        }
                    }
                    HStack {
                        Text(day,format:.dateTime.weekday(.wide).month(.abbreviated).day()).font(.headline)
                        Spacer()
                        Text("Central").font(.caption).foregroundStyle(.secondary)
                    }
                    let rides=groups[calendar.startOfDay(for:day)] ?? []
                    if rides.isEmpty {Text("No rides scheduled").foregroundStyle(.secondary)}
                    ForEach(rides){ride in
                        NavigationLink(destination:TripScreen(id:ride.id)){
                            HStack(spacing:12){
                                Text(ride.date,style:.time).font(.subheadline.bold()).monospacedDigit().foregroundStyle(Color.brandGold)
                                VStack(alignment:.leading,spacing:3){
                                    Text(ride.name).font(.headline).lineLimit(1)
                                    Text(ride.status.capitalized+" · "+ride.amount).font(.subheadline).foregroundStyle(.secondary)
                                }
                                Spacer()
                                Image(systemName:"chevron.right").font(.caption).foregroundStyle(.secondary)
                            }.padding(14).background(Color.panel,in:RoundedRectangle(cornerRadius:16))
                        }.buttonStyle(.plain)
                    }
                }.padding(.horizontal,16)
            }.driverSurface().navigationTitle("Schedule").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement:.topBarLeading){Button("Today"){day=Date()}}
                ToolbarItem(placement:.topBarTrailing){
                    NavigationLink {RouteBuilder(initialTime:newTime)} label:{Image(systemName:"plus")}
                        .accessibilityLabel("Schedule a ride")
                        .disabled(calendar.startOfDay(for:day)<calendar.startOfDay(for:Date()))
                }
            }
            .refreshable{await store.call("trips")}
            .task{await store.call("trips")}
        }.environment(\.timeZone,calendar.timeZone)
    }
    private var grid:some View {
        let lookup=groups
        return LazyVGrid(columns:Array(repeating:GridItem(.flexible(),spacing:0),count:7),spacing:3){
            ForEach(["Sun","Mon","Tue","Wed","Thu","Fri","Sat"],id:\.self){title in
                Text(title).font(.caption.bold()).foregroundStyle(.secondary)
            }
            ForEach(0..<(offset+days),id:\.self){cell in
                if cell<offset {Color.clear.frame(height:44)}
                else if let date=calendar.date(byAdding:.day,value:cell-offset,to:month) {
                    dayButton(date,rides:lookup[date] ?? [])
                }
            }
        }.padding(.vertical,12).background(Color.panel,in:RoundedRectangle(cornerRadius:20))
    }
    private func dayButton(_ date:Date,rides:[Pickup])->some View {
        let selected=calendar.isDate(date,inSameDayAs:day)
        let color=selected ? Color.plum : Color.brandGold
        return Button {day=date} label:{
            VStack(spacing:4){
                Text(String(calendar.component(.day,from:date))).font(.body.weight(.medium))
                HStack(spacing:3){
                    ForEach(0..<min(rides.count,3),id:\.self){i in
                        Circle().fill(rides[i].status=="pending" ? Color.orange : color).frame(width:5,height:5)
                    }
                }.frame(height:5)
            }.frame(maxWidth:.infinity,minHeight:44)
             .foregroundStyle(selected ? Color.plum : Color.white)
             .background(Circle().fill(selected ? Color.brandGold : Color.clear))
             .overlay(Circle().stroke(calendar.isDateInToday(date) ? Color.brandGold : Color.clear))
             .contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityLabel(Text(date,style:.date)).accessibilityValue("\(rides.count) rides")
    }
}
struct AlbumArt: View {
    let track:Track
    var size:CGFloat=54
    var artist=false
    var body:some View {
        AsyncImage(url:track.artwork.flatMap {URL(string:$0)}) { image in
            image.resizable().scaledToFill()
        } placeholder:{
            LinearGradient(colors:[Color.purple.opacity(0.5),Color.panel],startPoint:.topLeading,endPoint:.bottomTrailing)
                .overlay(Image(systemName:artist ? "person.fill":"music.note").foregroundStyle(Color.brandGold))
        }.frame(width:size,height:size)
            .clipShape(RoundedRectangle(cornerRadius:artist ? size/2:size*0.16))
    }
}
struct MusicRow: View {
    let track:Track
    let kind:String
    var body:some View {
        HStack(spacing:13){
            AlbumArt(track:track,artist:kind=="Artist")
            VStack(alignment:.leading,spacing:4){
                Text(track.title).font(.headline).foregroundStyle(.white).lineLimit(2)
                Text(track.artist).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer()
            Image(systemName:kind=="Song" ? "plus.circle.fill":"chevron.right")
                .font(.title3).foregroundStyle(Color.brandGold)
        }.contentShape(Rectangle()).padding(.vertical,4)
    }
}
struct MusicResults:Decodable {
    let songs:[Track]?
    let playlists:[Track]?
    let artists:[Track]?
}
struct MusicSearch: View {
    @FocusState private var focused:Bool
    @EnvironmentObject var store:DispatchStore
    @Binding var term:String
    @State private var kind="Song"
    @State private var selected:Track?
    @State private var rows:[Track]=[]
    @State private var note=""
    @State private var adding=false
    private var query:String {term.trimmingCharacters(in:.whitespacesAndNewlines)}
    private var signature:String {kind+"|"+query+"|"+(selected?.id ?? "")}
    var body:some View {
        Section {
            HStack {
                Image(systemName:"magnifyingglass").foregroundStyle(Color.brandGold)
                TextField("Search "+kind.lowercased()+"s",text:$term)
                    .focused($focused).autocorrectionDisabled().submitLabel(.search)
                if !term.isEmpty {
                    Button {term="";focused=true} label:{Image(systemName:"xmark.circle.fill")}
                        .buttonStyle(.plain).accessibilityLabel("Clear search")
                }
            }.padding(.vertical,6)
            Picker("Search by",selection:$kind){
                ForEach(["Song","Artist","Playlist"],id:\.self){Text($0)}
            }.pickerStyle(.segmented)
        }.listRowBackground(Color.panel)
        .onAppear{focused=true}
        .onChange(of:term){_,_ in selected=nil;rows=[]}
        .onChange(of:kind){_,_ in selected=nil;rows=[]}
        .task(id:signature){await search(signature)}
        if query.count>=2 {
            if let choice=selected {
                Section {
                    Button {selected=nil} label:{Label("Back to results",systemImage:"chevron.left")}
                    HStack(spacing:16){
                        AlbumArt(track:choice,size:92,artist:kind=="Artist")
                        VStack(alignment:.leading,spacing:6){
                            Text(choice.title).font(.title3.bold())
                            Text(kind=="Artist" ? "Top songs":choice.artist).foregroundStyle(.secondary)
                        }
                    }
                    if kind=="Playlist" && !rows.isEmpty {
                        Button("Add playlist · \(rows.count) songs"){queue(choice,"addPlaylist")}
                            .disabled(adding || store.snapshot?.service != true)
                    }
                }.listRowBackground(Color.panel)
            }
            if !note.isEmpty {Text(note).foregroundStyle(Color.brandGold).font(.callout).listRowBackground(Color.clear)}
            if !rows.isEmpty {
                Section(selected == nil ? kind+"s":"Songs") {
                    ForEach(Array(rows.enumerated()),id:\.offset){ entry in
                        Button {
                            focused=false
                            if selected==nil && kind != "Song" {rows=[];selected=entry.element}
                            else {queue(entry.element,"add")}
                        } label:{MusicRow(track:entry.element,kind:selected == nil ? kind:"Song")}
                        .disabled(adding || ((selected != nil || kind=="Song") && store.snapshot?.service != true))
                    }
                }.listRowBackground(Color.panel)
            }
        }
    }
    func queue(_ item:Track,_ op:String) {
        adding=true
        Task {
            await store.call(op,["id":item.id])
            if store.error.isEmpty {term=""}
            adding=false
        }
    }
    func search(_ requestID:String) async {
        rows=[];note=""
        guard query.count>=2 else{return}
        do {
            try await Task.sleep(for:.milliseconds(260))
            note="Searching Apple Music…"
            var request=URLRequest(url:URL(string:"https://zypkc.com/api")!)
            request.httpMethod="POST"
            request.setValue("application/json",forHTTPHeaderField:"Content-Type")
            request.setValue(UUID().uuidString.lowercased(),forHTTPHeaderField:"X-Rider")
            let op=selected == nil ? "catalog" : kind=="Artist" ? "artistSongs":"playlistTracks"
            request.httpBody=try JSONEncoder().encode(["op":op,"term":query,"kind":kind,"id":selected?.id ?? ""])
            let (data,_)=try await URLSession.shared.data(for:request)
            guard !Task.isCancelled,signature==requestID else{return}
            let result=try JSONDecoder().decode(MusicResults.self,from:data)
            if selected != nil || kind=="Song" {rows=result.songs ?? []}
            else if kind=="Artist" {rows=result.artists ?? []}
            else {rows=result.playlists ?? []}
            note=rows.isEmpty ? "No matches":""
        } catch {if !Task.isCancelled && signature==requestID {note="Music search unavailable. Try again."}}
    }
}
private struct RegisteredRider:Decodable,Identifiable {
    let id,name,email,phone,revision:String
}
private struct RegisteredPage:Decodable {let accounts:[RegisteredRider]}
private struct RiderAccounts:View {
    @EnvironmentObject var store:DispatchStore
    @State private var accounts:[RegisteredRider]=[]
    @State private var selected:RegisteredRider?
    @State private var filter=""
    @State private var working=false
    @State private var warning=""
    private var matches:[RegisteredRider] {
        accounts.filter{filter.isEmpty || ($0.name+" "+$0.email+" "+$0.phone).localizedCaseInsensitiveContains(filter)}
    }
    var body:some View {
        List {
            if working {ProgressView()}
            if !warning.isEmpty {Text(warning).foregroundStyle(.orange)}
            if !working && warning.isEmpty && matches.isEmpty {Text("No matching rider accounts.")}
            ForEach(matches){account in
                Section {
                    VStack(alignment:.leading){
                        Text(account.name).font(.headline)
                        Text(account.phone.usPhone+" · "+account.email).font(.caption)
                        Text("Account "+String(account.id.prefix(8))).font(.caption).foregroundStyle(.secondary)
                    }
                    AddRiderCard(contact:DriverContact(id:account.id,name:account.name,phone:account.phone,email:account.email))
                    NavigationLink("Saved Cards"){RiderCards(account:account.id,name:account.name)}
                    NavigationLink("Payments & refunds"){CustomerLedger(contact:DriverContact(id:account.id,name:account.name,phone:account.phone,email:account.email))}
                    Button("Delete Rider Account",role:.destructive){selected=account}.disabled(working)
                }
            }
        }.driverSurface().navigationTitle("Rider Accounts").navigationBarTitleDisplayMode(.inline)
        .searchable(text:$filter,prompt:"Name, phone or email")
        .task{await reload()}.refreshable{await reload()}
        .alert("Delete rider account?",isPresented:Binding(get:{selected != nil},set:{if !$0 {selected=nil}}),presenting:selected){account in
            Button("Delete Rider Account",role:.destructive){Task{await remove(account)}}
            Button("Cancel",role:.cancel){}
        } message:{account in
            Text("\(account.name)\n\(account.email)\n\(account.phone)\n\nThis permanently removes the ZYPKC login, profile, saved music and saved card links. Ride and payment records and separate contacts are kept.")
        }
    }
    private func reload() async {
        guard !working else{return}
        working=true;warning=""
        defer{working=false}
        do {
            var rows:[RegisteredRider]=[]
            repeat {
                let page=try await store.dispatchRequest("riderAccounts",["after":rows.last?.id ?? ""],as:RegisteredPage.self)
                rows.append(contentsOf:page.accounts)
                if page.accounts.count<100 {break}
            } while !Task.isCancelled
            accounts=rows.sorted{$0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending}
        }catch{warning=error.localizedDescription}
    }
    private func remove(_ account:RegisteredRider) async {
        working=true;warning=""
        defer{working=false}
        do {
            _ = try await store.dispatchRequest("deleteAccount",["account":account.id,"revision":account.revision],as:[String:Bool].self)
            accounts.removeAll{$0.id==account.id}
        }catch{store.error=error.localizedDescription;warning=error.localizedDescription}
    }
}
private struct CustomerRemoval:View {
    let customer:DriverContact
    let close:()->Void
    @EnvironmentObject var store:DispatchStore
    @State private var accounts:[RegisteredRider]=[]
    @State private var selected:RegisteredRider?
    @State private var removing=false
    @State private var working=false
    @State private var warning=""
    @State private var success=""
    var body:some View {
        Section("Delete Rider"){
            ForEach(accounts){rider in
                VStack(alignment:.leading,spacing:6){
                    Text(rider.name+" · "+rider.email).font(.subheadline)
                    Button("Delete Rider Account",role:.destructive){selected=rider}.buttonStyle(.borderless)
                }
            }
            Button(customer.id.hasPrefix("trip-") ? "Remove from Customers":"Delete Contact",role:.destructive){removing=true}
            if working {ProgressView()}
            if !warning.isEmpty {Text(warning).foregroundStyle(.orange);Button("Refresh"){Task{await lookup()}}}
            if !success.isEmpty {Text(success).foregroundStyle(.green)}
        }.disabled(working)
        .task(id:customer.number){await lookup()}
        .alert("Delete rider account?",isPresented:Binding(get:{selected != nil},set:{if !$0 {selected=nil}}),presenting:selected){rider in
            Button("Delete Rider Account",role:.destructive){Task{await remove(rider)}}
            Button("Cancel",role:.cancel){}
        } message:{rider in
            Text("\(rider.name)\n\(rider.email)\n\(rider.phone.usPhone)\n\nDeletes the login, saved music and account card links. Separate contacts and transaction history remain.")
        }
        .alert("Remove \(customer.name) from Customers?",isPresented:$removing){
            Button("Remove",role:.destructive){Task{await remove(nil)}}
            Button("Cancel",role:.cancel){}
        } message:{
            Text("Removes the driver contact and its saved card links. Rider logins, ride history and payment records are kept.")
        }
    }
    private func lookup() async {
        working=true;warning="";accounts=[]
        defer{working=false}
        do {
            var after=""
            var found=[RegisteredRider]()
            repeat {
                let page=try await store.dispatchRequest("riderAccounts",["after":after],as:RegisteredPage.self)
                found.append(contentsOf:page.accounts.filter{String($0.phone.suffix(10))==customer.number})
                guard page.accounts.count==100,let last=page.accounts.last else{break}
                after=last.id
            }while !Task.isCancelled
            if !Task.isCancelled {accounts=found}
        } catch {warning=error.localizedDescription}
    }
    private func remove(_ rider:RegisteredRider?) async {
        guard !working else{return}
        working=true;warning="";success=""
        defer{working=false}
        do {
            if let rider {
                _ = try await store.dispatchRequest("deleteAccount",["account":rider.id,"revision":rider.revision],as:[String:Bool].self)
                accounts.removeAll{$0.id==rider.id}
                success="Rider account deleted."
            } else {
                var fields=["phone":customer.number]
                if customer.id.hasPrefix("trip-"){fields["trip"]=String(customer.id.dropFirst(5))}
                else {fields["id"]=customer.id;fields["revision"]=customer.revision}
                _ = try await store.dispatchRequest("deleteContact",fields,as:[String:Bool].self)
                store.hiddenCustomers.insert(customer.number)
                store.contacts.removeAll{$0.id==customer.id}
                close()
            }
        } catch {warning=error.localizedDescription}
    }
}
struct PeopleView: View {
    @EnvironmentObject var store:DispatchStore
    @State private var editing:DriverContact?
    @State private var filter=""
    var directory:[DriverContact] {
        var byPhone=[String:DriverContact]()
        for t in store.trips where !t.phone.isEmpty {
            let item=DriverContact(id:"trip-"+t.id,name:t.name,phone:t.phone,email:t.email)
            if !store.hiddenCustomers.contains(item.number) || !["completed","canceled","declined","expired"].contains(t.status) {byPhone[item.number]=item}
        }
        for saved in store.contacts {byPhone[saved.number]=saved}
        return byPhone.values.filter { c in
            filter.isEmpty || (c.name+" "+c.phone+" "+c.email).localizedCaseInsensitiveContains(filter)
        }.sorted{$0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending}
    }
    var body: some View {
        NavigationStack {
            List {
                NavigationLink {RiderAccounts()} label:{Label("Rider Accounts",systemImage:"person.crop.circle.badge.checkmark")}
                if directory.isEmpty {Text(filter.isEmpty ? "Tap + to add a customer.":"No matches")}
                ForEach(directory){c in
                    NavigationLink(destination:CustomerProfile(original:c)){
                        HStack(spacing:12) {
                            Text(String(c.name.prefix(1)).uppercased()).font(.headline).foregroundStyle(Color.brandGold)
                                .frame(width:40,height:40).background(Color.brandGold.opacity(0.12),in:Circle())
                            VStack(alignment:.leading,spacing:3){
                                Text(c.name).font(.headline)
                                Text(c.phone.usPhone).font(.subheadline).foregroundStyle(.secondary)
                            }
                        }.padding(.vertical,4)
                    }
                }
            }.driverSurface().navigationTitle("Customers").navigationBarTitleDisplayMode(.inline)
             .searchable(text:$filter,prompt:"Name, phone or email")
             .toolbar {ToolbarItem(placement:.topBarTrailing){Button {editing=DriverContact()} label:{Image(systemName:"plus")}.accessibilityLabel("Add Customer")}}
             .sheet(item:$editing){c in ContactEditor(item:c).environmentObject(store)}
             .task {await store.call("contacts")}
             .refreshable {await store.call("contacts");await store.call("trips")}
        }
    }
}
struct CustomerProfile:View {
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject var store:DispatchStore
    let original:DriverContact
    @State private var editing:DriverContact?
    private var customer:DriverContact {
        store.contacts.first(where:{$0.id==original.id}) ?? store.contacts.first(where:{$0.number==original.number}) ?? original
    }
    var body:some View {
        let c=customer
        let rides=store.trips.filter{String($0.phone.suffix(10))==c.number}
        List {
            Section {
                if let url=URL(string:"tel:"+c.number){Link(c.phone.usPhone,destination:url)}
                if !c.email.isEmpty {Text(c.email)}
                if !c.address.isEmpty {Text(c.address)}
                if !c.notes.isEmpty {Text(c.notes).foregroundStyle(.secondary)}
            }
            Section {
                AddRiderCard(contact:c)
                if !c.id.hasPrefix("trip-") {
                    NavigationLink("Saved Cards"){RiderCards(account:"contact:"+c.id,name:c.name)}
                }
                NavigationLink("Schedule a ride",destination:RouteBuilder(contact:c))
                NavigationLink("Payments & refunds",destination:CustomerLedger(contact:c))
                if !rides.isEmpty {
                    NavigationLink("Ride history") {
                        List(rides.reversed().map{$0}){r in
                            NavigationLink(r.date.rideStamp+" · "+r.status,destination:TripScreen(id:r.id))
                        }.driverSurface().navigationTitle("Ride history")
                    }
                }
            }
            CustomerRemoval(customer:c){dismiss()}
        }.driverSurface().navigationTitle(c.name).navigationBarTitleDisplayMode(.inline)
         .toolbar{ToolbarItem(placement:.topBarTrailing){Button(c.revision.isEmpty ? "Save contact":"Edit"){editing=c}}}
         .sheet(item:$editing){item in ContactEditor(item:item).environmentObject(store)}
    }
}
struct ContactEditor:View {
    @EnvironmentObject var store:DispatchStore
    @Environment(\.dismiss) private var dismiss
    @State var item:DriverContact
    @State private var saving=false
    @State private var warning=""
    var body:some View {
        NavigationStack {
            Form {
                Section("Customer"){
                    TextField("Full name",text:$item.name).textContentType(.name)
                    TextField("Phone number",text:$item.phone).keyboardType(.phonePad).textContentType(.telephoneNumber)
                    TextField("Email (optional)",text:$item.email).textInputAutocapitalization(.never).keyboardType(.emailAddress)
                    AddressPicker(label:"Pickup address (optional)",value:$item.address)
                }
                Section("Payment card") {
                    AddRiderCard(contact:item)
                        .disabled(item.name.isEmpty || item.number.count != 10)
                        .onChange(of:store.contacts.map{$0.id}){_,_ in
                            if item.revision.isEmpty,let c=store.contacts.first(where:{$0.number==item.number && $0.name==item.name}) {
                                item.id=c.id
                                item.revision=c.revision
                            }
                        }
                }
                Section("Private driver notes"){
                    TextField("Notes (optional)",text:$item.notes,axis:.vertical).lineLimit(3...8)
                }
                if !warning.isEmpty {Text(warning).foregroundStyle(.red)}
            }
            .driverSurface().navigationTitle(item.revision.isEmpty ? "Add Customer":"Edit Customer")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement:.cancellationAction){Button("Cancel"){dismiss()}.disabled(saving)}
                ToolbarItem(placement:.confirmationAction){
                    Button(saving ? "Saving…":"Save"){
                        saving=true
                        Task {
                            await store.call("saveContact",["id":item.revision.isEmpty ? "":item.id,"revision":item.revision,"name":item.name,"phone":item.phone,"email":item.email,"address":item.address,"notes":item.notes])
                            saving=false
                            warning=store.contactError
                            if warning.isEmpty {dismiss()}
                        }
                    }.disabled(saving || item.name.isEmpty || item.phone.isEmpty)
                }
            }
        }
    }
}
struct ReceivedPayment:View {
    let trip:Pickup
    @EnvironmentObject var store:DispatchStore
    @State private var choosing=false
    @State private var way=""
    @State private var confirm=false
    var body:some View {
        Section("Payment") {
            RideCardOptions(trip:trip)
            if trip.paymentURL != nil {
                Button("Check payment"){Task{await store.call("checkPayment",["trip":trip.id])}}
                Button("Close unpaid checkout"){Task{await store.call("closePayment",["trip":trip.id])}}
            } else {
                if trip.status=="arrived" && (trip.cash==true || trip.stops.isEmpty) {
                    Button("Cash received · "+trip.amount){select("Cash")}
                }
                if trip.direct==true {
                    Button("Mark as Paid elsewhere"){choosing=true}
                        .confirmationDialog("How did they pay?",isPresented:$choosing,titleVisibility:.visible){
                            ForEach(["Card","Tap to Pay","Apple Pay","Venmo","Cash App","Other"],id:\.self){method in
                                Button(method){select(method)}
                            }
                        }
                }
            }
        }
        .alert("Received "+trip.amount+" by "+way+"?",isPresented:$confirm){
            Button("Cancel",role:.cancel){}
            Button("Mark as Paid"){
                Task {
                    if way=="Cash" { await store.call("cash",["trip":trip.id]) }
                    else { await store.call("markPaid",["trip":trip.id,"received":true,"amount":trip.fare+trip.tip,"method":way]) }
                }
            }
        }
    }
    func select(_ method:String){way=method;confirm=true}
}
struct TripScreen: View {
    let id:String
    var closeCover:(()->Void)?=nil
    private func closeRide(){if let closeCover {closeCover()} else {dismiss()}}
    @EnvironmentObject var store:DispatchStore
    @State var text=""
    @State var confirm=false
    @State var starting=false
    @State var price=""
    @State private var editingRidePrice=false
    @State private var editedPrice=""
    @State var cancelRide=false
    @State private var confirmDeleteRide=false
    @Environment(\.dismiss) private var dismiss
    @State private var detailsOpen=false
    private var active:Pickup? {store.trips.first{$0.id==id && ["approved","on the way","arrived","riding"].contains($0.status)}}
    var body:some View {
        Group {
            if let trip=active {
                NavigationRide(trip:trip,detailsOpen:$detailsOpen,back:{closeRide()})
            } else {details}
        }
        .onAppear{store.visiblePickup=id}
        .onDisappear{if store.visiblePickup==id {store.visiblePickup=nil}}
        .sheet(isPresented:$detailsOpen){
            NavigationStack {
                details.toolbar {
                    ToolbarItem(placement:.confirmationAction){Button("Done"){detailsOpen=false}}
                }
            }.presentationDetents([.medium,.large])
        }
        .onChange(of:active?.routeKey){old,new in if old != nil && new != nil {detailsOpen=false}}
        .onChange(of:active?.status){_,status in if status=="riding" {detailsOpen=false}}
        .onChange(of:active?.status){previous,status in
            if previous != nil && status == nil {
                detailsOpen=false
                closeRide()
            }
        }
    }
    private var details:some View {
        List {
            if let t=store.trips.first(where:{$0.id==id}){
                Section(t.status=="on the way" ? "En route" : t.status.capitalized){
                    HStack{
                        Text(t.name).font(.headline)
                        Spacer()
                        Text(t.amount).font(.headline).foregroundStyle(Color.brandGold)
                    }
                    if t.direct == true && !t.paid && t.paymentURL == nil && ["approved","on the way","arrived"].contains(t.status) {
                        Button("Edit ride price"){editedPrice=String(format:"%.2f",Double(t.fare)/100);editingRidePrice=true}
                         .alert("Edit ride price",isPresented:$editingRidePrice){
                            TextField("Amount",text:$editedPrice).keyboardType(.decimalPad)
                            Button("Cancel",role:.cancel){}
                            Button("Save") {
                                let value=editedPrice.replacingOccurrences(of:",",with:".")
                                guard value.range(of:"^[0-9]{1,5}([.][0-9]{1,2})?$",options:.regularExpression) != nil,let dollars=Double(value),dollars>0,dollars<=10000 else {store.error="Enter a valid ride price.";return}
                                Task{await store.call("editPrice",["trip":id,"previous":t.fare,"cents":Int((dollars*100).rounded())])}
                            }
                        }
                    }
                    if !t.paid, let failure=t.paymentFailures?.first {
                        Label(failure.reason+" · "+rideMoney(failure.amount),systemImage:"exclamationmark.triangle.fill")
                            .foregroundStyle(.orange)
                    }
                    if !t.phone.isEmpty,let url=URL(string:"tel:"+t.phone){Link(t.phone.usPhone,destination:url)}
                    if ["pending","approved","on the way","arrived","riding"].contains(t.status) {
                        NavigationLink("Add Stop or Change Drop-off"){RouteEditor(ride:t)}
                    }
                    Text(t.payment)
                    if let paid=t.captured,t.paid,paid != t.fare+t.tip {
                        LabeledContent("Fare adjustment",value:rideMoney(t.fare+t.tip-paid)).foregroundStyle(Color.orange)
                    }
                }
                Section("Route and timing") {
                    RideRecord(from:t.from,to:t.to,stops:t.stops,pickup:t.time,history:t.history)
                }
                if t.paid && t.status != "refunding" {
                    ReceiptButton(trip:t)
                    NavigationLink("Payments & refunds"){
                        List {
                            RefundPanel(id:t.id,refundable:t.refundable,refunded:t.refunded,refundStatus:t.refundStatus,pending:t.refundRequest?.cents,store:store,cash:t.cashReceived != nil,external:t.externalPaid == true)
                        }.driverSurface().navigationTitle("Payments")
                    }
                }
                if (t.direct == true || t.cash == true) && !t.paid && ["approved","on the way","arrived"].contains(t.status) {
                    ReceivedPayment(trip:t)
                } else if !t.phone.isEmpty {
                    Section("Payment card"){AddRiderCard(contact:t.cardContact)}
                }
                Section("Ride controls"){
                    if t.status=="pending" {
                        if let count=t.legCount {Text("Series of "+String(count)+" rides. Approve from the earliest pickup. Later fares are due on each pickup day.")}
                        Button(t.approval){confirm=true}
                        Button("Decline",role:.destructive){change("declined")}
                    }
                    if t.status=="charging" {Button("Check payment"){change("approved")}}
                    if t.status=="payment required" {Text("Payment failed. Ask for a new booking before departure.")}
                    if ["approved","on the way","arrived"].contains(t.status) {
                        Button(t.date > Date() ? "Start Ride Early":"Start Ride"){starting=true}
                            .disabled(!t.paid || store.busy)
                            .alert("Is the rider in the car?",isPresented:$starting){
                                Button("Start Ride"){Task{await store.call("status",["trip":id,"early":true,"status":"riding"])}}
                                Button("Cancel",role:.cancel){}
                            }
                        if !t.paid {Text("Collect payment to start.").font(.footnote)}
                    }
                }.confirmationDialog(t.approval+"?",isPresented:$confirm,titleVisibility:.visible){
                    Button(t.approval){change("approved")}
                }
                if ["pending","approved","arrived","on the way","payment required"].contains(t.status) && !(t.cash == true && t.paid) && t.externalPaid != true {
                    Button("Cancel ride",role:.destructive){cancelRide=true}
                    .confirmationDialog("Cancel and refund any card payment?",isPresented:$cancelRide,titleVisibility:.visible){
                        Button("Cancel and refund",role:.destructive){Task{await store.call("cancel",["trip":id])}}
                    }
                }
                if !t.phone.isEmpty {DisclosureGroup("Standing price") {
                    Text("Future trips between these addresses in either direction. Enter 0 to return to mileage pricing.")
                    TextField("Price in dollars",text:$price).keyboardType(.decimalPad)
                    Button("Save standing price"){
                        if let value=Double(price),value>=0,value<=10000 {
                            Task{await store.call("rate",["trip":id,"cents":Int((value*100).rounded())]);price=""}
                        }
                    }
                }
                }
                if ["completed","declined","expired","canceled"].contains(t.status) {
                    Section {
                        Button("Delete Ride", role: .destructive) { confirmDeleteRide=true }
                            .disabled(store.busy || t.refundRequest != nil || t.refundStatus == "pending")
                            .alert("Delete ride for \(t.name)?", isPresented: $confirmDeleteRide) {
                                Button("Cancel", role: .cancel) {}
                                Button("Delete Ride", role: .destructive) {
                                    Task {
                                        await store.call("deleteRide", ["trip":id])
                                        if !store.trips.contains(where: { $0.id == id }) { closeRide() }
                                    }
                                }
                            } message: {
                                Text("\(t.date.rideStamp) · \(t.amount)\nRemove from Schedule and driver ride history? Rider history and payment records will remain. No refund will be issued.")
                            }
                        if t.refundRequest != nil || t.refundStatus == "pending" {
                            Text("A refund is pending. Check Payments & refunds.").font(.footnote)
                        }
                    }
                }
                if t.direct != true {DisclosureGroup("Messages") {
                    ForEach(t.messages.indices,id:\.self){i in
                        Text((t.messages[i].driver ? "You: ":"Rider: ")+t.messages[i].text)
                    }
                    TextField("Reply",text:$text)
                    Button("Send"){let reply=text;Task{await store.call("message",["trip":id,"text":reply]);if store.error.isEmpty{text=""}}}.disabled(text.isEmpty)
                }}
            }
        }.driverSurface().navigationTitle("Ride details").navigationBarTitleDisplayMode(.inline)
    }
    func change(_ value:String){
        Task {
            await store.call("status",["trip":id,"status":value])
        }
    }
}
private struct RiderFeedback:Identifiable,Decodable {
    let id,stars:Int
    let created:Double
    let kind,name,email,phone,comments:String
    var heading:String {kind=="review" ? "Review · \(stars)/5" : "Suggestion"}
    var date:String {Date(timeIntervalSince1970:created/1000).rideStamp}
    var lines:String {
        [heading,date,name.isEmpty ? "Anonymous" : name,phone,email,comments].filter{!$0.isEmpty}.joined(separator:"\n")
    }
}
private struct InboxPage:Decodable {let items:[RiderFeedback]}
private struct FeedbackMail:Identifiable {let id=UUID();let body:String}
private struct MailSheet:UIViewControllerRepresentable {
    let text:String
    final class Coordinator:NSObject,MFMailComposeViewControllerDelegate {
        func mailComposeController(_ controller:MFMailComposeViewController,didFinishWith result:MFMailComposeResult,error:Error?){
            controller.dismiss(animated:true)
        }
    }
    func makeCoordinator()->Coordinator {Coordinator()}
    func makeUIViewController(context:Context)->MFMailComposeViewController {
        let mail=MFMailComposeViewController()
        mail.mailComposeDelegate=context.coordinator
        mail.setToRecipients(["driverbrent@zypkc.com"])
        mail.setSubject("ZYPKC rider feedback")
        mail.setMessageBody(text,isHTML:false)
        return mail
    }
    func updateUIViewController(_ controller:MFMailComposeViewController,context:Context){}
}
private struct FeedbackInbox:View {
    @EnvironmentObject var store:DispatchStore
    @State private var items:[RiderFeedback]=[]
    @State private var picked=Set<Int>()
    @State private var filter="All"
    @State private var confirm=false
    @State private var loading=false
    @State private var message=""
    @State private var mail:FeedbackMail?
    private var visible:[RiderFeedback] {items.filter{filter=="All" || $0.kind==filter}}
    private var selection:[RiderFeedback] {visible.filter{picked.contains($0.id)}}
    var body:some View {
        List {
            Picker("Show",selection:$filter){
                Text("All").tag("All")
                Text("Reviews").tag("review")
                Text("Suggestions").tag("suggestion")
            }.pickerStyle(.segmented).onChange(of:filter){_,_ in picked.removeAll()}
            if loading {ProgressView()}
            if !message.isEmpty {Text(message)}
            if visible.isEmpty && !loading && message.isEmpty {Text("No feedback yet.")}
            ForEach(visible){item in
                Button {
                    if picked.contains(item.id){picked.remove(item.id)}else{picked.insert(item.id)}
                } label:{
                    HStack(alignment:.top){
                        Image(systemName:picked.contains(item.id) ? "checkmark.circle.fill":"circle")
                        VStack(alignment:.leading,spacing:6){
                            Text(item.heading).bold()
                            Text(item.date).font(.caption).foregroundStyle(.secondary)
                            Text(item.name.isEmpty ? "Anonymous":item.name).foregroundStyle(.white)
                            if !item.phone.isEmpty {Text(item.phone.usPhone)}
                            if !item.email.isEmpty {Text(item.email)}
                            if !item.comments.isEmpty {Text(item.comments).foregroundStyle(.white)}
                        }
                    }
                }
            }
        }.navigationTitle("Rider feedback").navigationBarTitleDisplayMode(.inline)
        .task {await loadInbox()}.refreshable {await loadInbox()}
        .safeAreaInset(edge:.bottom){
            HStack {
                Button(picked.count==visible.count ? "Clear":"Select all"){
                    picked=picked.count==visible.count ? [] : Set(visible.map{$0.id})
                }
                Spacer()
                if MFMailComposeViewController.canSendMail(){
                    Button("Email (\(selection.count))"){mail=FeedbackMail(body:exportText)}.disabled(picked.isEmpty)
                } else {
                    ShareLink(item:exportText,subject:Text("ZYPKC rider feedback")){Text("Share (\(selection.count))")}.disabled(picked.isEmpty)
                }
                Spacer()
                Button("Delete",role:.destructive){confirm=true}.disabled(picked.isEmpty)
            }.disabled(loading || visible.isEmpty).padding().background(.ultraThinMaterial)
        }
        .sheet(item:$mail){draft in MailSheet(text:draft.body)}
        .confirmationDialog("Delete \(selection.count) selected entries?",isPresented:$confirm,titleVisibility:.visible){
            Button("Delete permanently",role:.destructive){Task{await removePicked()}}
        }
    }
    private var exportText:String {selection.map{$0.lines}.joined(separator:"\n\n────────\n\n")}
    private func loadInbox() async {
        guard !loading else{return}
        loading=true;message=""
        defer{loading=false}
        do {
            var rows:[RiderFeedback]=[]
            while !Task.isCancelled {
                var args:[String:Any]=[:]
                if let last=rows.last {args["before"]=last.id}
                let page=try await store.dispatchRequest("feedbackInbox",args,as:InboxPage.self)
                rows.append(contentsOf:page.items)
                if page.items.count<100 {break}
            }
            items=rows;picked.removeAll()
        }catch{message=error.localizedDescription}
    }
    private func removePicked() async {
        loading=true
        do {
            let ids=selection.map{$0.id}
            for start in stride(from:0,to:ids.count,by:200){
                let batch=Array(ids.dropFirst(start).prefix(200))
                _ = try await store.dispatchRequest("deleteFeedback",["ids":batch],as:[String:Bool].self)
                items.removeAll{batch.contains($0.id)}
                picked.subtract(batch)
            }
        }catch{message=error.localizedDescription}
        loading=false
    }
}

struct Options: View {
    @EnvironmentObject var store:DispatchStore
    @AppStorage("pickupBuffer") private var buffer=5
    @State private var endingService=false
    var body: some View {
        NavigationStack {
            List {
                if store.snapshot?.service==true {
                    Section("Shift") {
                        Button("End Service",role:.destructive){endingService=true}
                            .confirmationDialog("Stop music access for this shift?",isPresented:$endingService,titleVisibility:.visible){
                                Button("End Service",role:.destructive){Task{await store.call("service")}}
                            }
                    }
                }
                NavigationLink {FeedbackInbox()} label:{Label("Reviews & Suggestions",systemImage:"star.bubble")}
                NavigationLink("Music controls"){MusicDesk()}
                Section("Pickup alerts"){
                    Stepper("Arrive \(buffer) min early",value:$buffer,in:0...30)
                    if !store.alertWarning.isEmpty {Text(store.alertWarning)}
                }
                Section("Passenger QR code"){
                    let filter=CIFilter.qrCodeGenerator()
                    let image=qr(filter)
                    if let image {Image(uiImage:image).interpolation(.none).resizable().scaledToFit().padding().background(.white)}
                    Text("https://zypkc.com/scan")
                }
                Button("Allow Apple Music"){Task{await store.authorize()}}
                Button("Sign out",role:.destructive){store.signOut()}.disabled(store.snapshot?.service==true)
            }.driverSurface().navigationTitle("Settings")
        }
    }
    func qr(_ f:CIFilter & CIQRCodeGenerator)->UIImage? {
        f.message=Data("https://zypkc.com/scan".utf8)
        guard let ci=f.outputImage,let cg=CIContext().createCGImage(ci,from:ci.extent) else {return nil}
        return UIImage(cgImage:cg)
    }
}
struct AddressPicker: View {
    let label:String
    @Binding var value:String
    @State private var choices:[String]=[]
    @State private var selected=""
    @FocusState private var focused:Bool
    struct Matches:Decodable {let choices:[String]}
    var body:some View {
        TextField(label,text:$value).focused($focused).textContentType(.fullStreetAddress).autocorrectionDisabled()
            .task(id:value){
                let term=value
                choices=[]
                guard term.count>=2,term != selected else{return}
                do {
                    try await Task.sleep(for:.milliseconds(160))
                    var req=URLRequest(url:URL(string:"https://zypkc.com/api")!)
                    req.httpMethod="POST"
                    req.setValue("application/json",forHTTPHeaderField:"Content-Type")
                    req.setValue(UUID().uuidString.lowercased(),forHTTPHeaderField:"X-Rider")
                    req.httpBody=try JSONEncoder().encode(["op":"suggest","term":term])
                    let (data,_)=try await URLSession.shared.data(for:req)
                    if !Task.isCancelled && value==term {choices=try JSONDecoder().decode(Matches.self,from:data).choices}
                } catch {}
            }
        if focused {
            ForEach(choices,id:\.self){item in
                Button(item){selected=item;value=item;choices=[];focused=false}.buttonStyle(.borderless)
            }
        }
    }
}
struct PaymentCode:View {
    let value:String
    var image:UIImage?{
        let filter=CIFilter.qrCodeGenerator()
        filter.message=Data(value.utf8)
        guard let output=filter.outputImage,let cg=CIContext().createCGImage(output,from:output.extent) else{return nil}
        return UIImage(cgImage:cg)
    }
    var body:some View {
        if let image {Image(uiImage:image).interpolation(.none).resizable().scaledToFit().padding().background(.white)}
    }
}
struct FareMap:View {
    let quote:FareQuote
    var body:some View {
        RouteDrawing(line:RideLine(geometry:quote.geometry))
            .frame(height:240).clipShape(RoundedRectangle(cornerRadius:16))
    }
}
struct RouteBuilder: View {
    @EnvironmentObject var store:DispatchStore
    @Environment(\.dismiss) private var dismiss
    @State private var customer:DriverContact
    @State private var pickup:String
    @State private var destination=""
    @State private var stops:[String]=[]
    @State private var time=Date().addingTimeInterval(3600)
    @State private var count=1
    @State private var working=false
    @State private var quote:FareQuote?
    @State private var ridePrice=""
    private var priceInCents:Int? {
        let raw=ridePrice.replacingOccurrences(of:",",with:".")
        guard raw.range(of:"^[0-9]{1,5}([.][0-9]{1,2})?$",options:.regularExpression) != nil,
              let dollars=Double(raw),dollars>0,dollars<=10000 else{return nil}
        return Int((dollars*100).rounded())
    }
    @State private var warning=""
    @State private var requestID=UUID().uuidString.lowercased()
    @State private var rideTexts=false
    @State private var saved=false
    let walkUp:Bool
    @State private var collecting=false
    @State private var created=false
    @State private var locating=false
    init(contact:DriverContact=DriverContact(),walkUp:Bool=false,initialTime:Date=Date().addingTimeInterval(3600)){
        _time=State(initialValue:initialTime)
        self.walkUp=walkUp
        _customer=State(initialValue:contact)
        _pickup=State(initialValue:contact.address)
    }
    var fields:[String:Any] {
        ["walkUp":walkUp,"name":customer.name,"phone":customer.phone,"email":customer.email,"from":pickup,"to":destination,"stops":stops,"count":count,"time":Int(time.timeIntervalSince1970)*1000,"requestId":requestID]
    }
    var inputs:[String] {
        [pickup,destination,customer.phone,customer.name,String(count),String(time.timeIntervalSince1970)]+stops
    }
    var body:some View {
        Form {
            Section("Rider"){
                if !store.contacts.isEmpty {
                    Menu("Select a saved customer"){
                        ForEach(store.contacts){c in Button(c.name+" · "+c.phone.usPhone){customer=c;if !walkUp {pickup=c.address}}}
                    }
                }
                TextField(walkUp ? "Rider name (optional)" : "Customer name",text:$customer.name).textContentType(.name)
                TextField(walkUp ? "Phone (optional)" : "Phone",text:Binding(get:{customer.phone.usPhone},set:{customer.phone=$0.filter{$0.isNumber}})).keyboardType(.phonePad).textContentType(.telephoneNumber)
                TextField("Receipt email (optional)",text:$customer.email).textContentType(.emailAddress)
                    .keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                if customer.number.count==10 {
                    Toggle("Rider agreed to ride texts",isOn:$rideTexts)
                    Text("Ask first. ZYPKC sends optional ride updates, arrival and payment texts. Frequency varies. Message and data rates may apply. Reply STOP to stop or HELP for help.").font(.footnote).foregroundStyle(.secondary)
                }
                Stepper("Passengers · \(count)",value:$count,in:1...4)
            }
            Section("Route") {
                if walkUp {
                    Button(locating ? "Finding pickup…" : "Use current location") {Task{await locate()}}
                        .disabled(locating)
                }
                AddressPicker(label:"Pickup",value:$pickup)
                ForEach(stops.indices,id:\.self){i in AddressPicker(label:"Stop",value:$stops[i])}
                if stops.count<8 {Button("Add stop"){stops.append("")}}
                if !stops.isEmpty {Button("Remove last stop"){stops.removeLast()}}
                AddressPicker(label:"Destination",value:$destination)
                if !walkUp { VStack(alignment:.leading,spacing:8){
                    Text("Pickup · Central time").font(.subheadline)
                    DatePicker("Pickup",selection:$time).labelsHidden().environment(\.timeZone,TimeZone(identifier:"America/Chicago")!)
                }}
            }
            Section {
                Button {submit(false)} label:{
                    Label(working ? "Please wait…":"Review Ride",systemImage:"map").frame(maxWidth:.infinity)
                }.buttonStyle(.borderedProminent).foregroundStyle(Color.plum)
                if let q=quote {
                    VStack(alignment:.leading,spacing:6){
                        FareMap(quote:q)
                        HStack{
                            Text("Ride price").font(.headline)
                            Spacer()
                            Text("$").foregroundStyle(Color.brandGold)
                            TextField("0.00",text:$ridePrice).keyboardType(.decimalPad)
                                .font(.title2.bold()).foregroundStyle(Color.brandGold).multilineTextAlignment(.trailing)
                                .frame(maxWidth:130).accessibilityLabel("Ride price in dollars")
                            Image(systemName:"pencil").foregroundStyle(.secondary)
                        }
                        if priceInCents != q.total {
                            Button("Reset to "+q.amount){ridePrice=String(format:"%.2f",Double(q.total)/100)}.buttonStyle(.borderless)
                        } else if q.standing {Text("Standing price applied")}
                    }
                }
                if !warning.isEmpty {Text(warning).foregroundStyle(.orange)}
                Button {submit(true)} label:{
                    Label(walkUp ? "Create Zyp Ride" : "Schedule Ride",systemImage:walkUp ? "banknote" : "calendar.badge.plus").frame(maxWidth:.infinity)
                }.buttonStyle(.borderedProminent).foregroundStyle(Color.plum).disabled(quote==nil)
                if !walkUp {Text("Save directly to Schedule. Collect payment at pickup. No link is sent and no card is charged.").font(.footnote).foregroundStyle(.secondary)}
            }.listRowBackground(Color.panel)
        }
        .disabled(working || saved || created)
        .scrollDismissesKeyboard(.immediately)
        .driverSurface().navigationTitle(walkUp ? "Zyp Ride" : "Schedule a ride")
        .navigationDestination(isPresented:$collecting){TripScreen(id:requestID)}
        .onChange(of:collecting){_,open in if created && !open {dismiss()}}
        .navigationBarTitleDisplayMode(.inline)
        .task{if walkUp && pickup.isEmpty && !created {await locate()};await store.call("contacts")}
        .onChange(of:inputs){_,_ in quote=nil;warning="";requestID=UUID().uuidString.lowercased()}
        .onChange(of:customer.phone){_,_ in rideTexts=false}
        .onChange(of:customer.name){_,_ in rideTexts=false}
        .alert("Ride scheduled",isPresented:$saved){Button("Done"){dismiss()}} message:{Text(customer.name+" · "+time.rideStamp)}
    }
    func locate() async {
        guard !locating else {return}
        locating=true
        let original=pickup
        defer {locating=false}
        if let location=await store.pickupHere(), pickup==original && !working && !created {pickup=location}
        else if pickup.isEmpty {warning="Enter the pickup address or enable Location in Settings."}
    }
    func submit(_ save:Bool){
        guard !working else{return}
        guard !pickup.isEmpty,!destination.isEmpty,!stops.contains("") else{warning="Complete the pickup, stops and destination.";return}
        working=true;warning=""
        Task {
            defer{working=false}
            do {
                var body=fields
                if save, let quote {
                    guard let edited=priceInCents else {warning="Enter a valid ride price.";return}
                    body["total"]=quote.total
                    body["rideTexts"]=rideTexts
                    body["textNumber"]="+1"+customer.number
                    if edited != quote.total {body["ridePrice"]=edited}
                    let reply=try await store.dispatchRequest("scheduleRide",body,as:TripList.self)
                    store.trips=reply.trips.sorted{$0.time<$1.time}
                    if walkUp {created=true;collecting=true} else {saved=true}
                }else{
                    let reviewed=try await store.dispatchRequest("estimate",body,as:FareQuote.self)
                    ridePrice=String(format:"%.2f",Double(reviewed.total)/100)
                    quote=reviewed
                }
            }catch {warning=error.localizedDescription}
        }
    }
}
struct CustomerLedger: View {
    struct Refund: Decodable {
        let cents:Int
        let status:String
        let reason,reference:String?
        let time:Double?
    }
    struct Receipt: Decodable,Identifiable {
        let history:RideHistory?
        let id,name,from,to,status,method:String
        let stops:[String]
        let time:Double
        let paymentFailures:[PaymentFailure]?
        let paidAt,failedAt:Double?
        let reference:String?
        let fare,tip,paid,refunded,pending,refundable:Int
        let resume:Int?
        let externalPaid:Bool?
        let refunds:[Refund]
    }
    struct Page:Decodable { let entries:[Receipt]; let next:Int? }
    let contact:DriverContact
    @EnvironmentObject var store:DispatchStore
    @State private var entries:[Receipt]=[]
    @State private var next:Int?
    @State private var loading=false
    @State private var problem=""
    private func money(_ cents:Int)->String { rideMoney(cents) }
    private func date(_ ms:Double)->String { Date(timeIntervalSince1970:ms/1000).rideStamp }
    var body:some View {
        List {
            if !problem.isEmpty {Text(problem).foregroundStyle(.orange)}
            AddRiderCard(contact:contact)
            NavigationLink("Outside payments"){StripeHistory(contact:contact)}
            if entries.isEmpty && !loading && problem.isEmpty {Text("No ride transactions yet.")}
            ForEach(entries) { t in
                Section(date(t.time)+" · "+t.status) {
                    RideRecord(from:t.from,to:t.to,stops:t.stops,pickup:t.time,history:t.history)
                    LabeledContent("Ride",value:money(t.fare))
                    LabeledContent("Tip",value:money(t.tip))
                    LabeledContent(t.method,value:money(t.paid))
                    if let stamp=t.paidAt {Text("Received "+date(stamp)).font(.caption)}
                    ForEach(t.paymentFailures ?? []) { failure in
                        VStack(alignment:.leading) {
                            Text(failure.reason+" · "+money(failure.amount)).foregroundStyle(.orange)
                            Text(date(failure.time)).font(.caption)
                        }
                    }
                    if t.paymentFailures?.isEmpty != false, let stamp=t.failedAt {Text("Payment failed "+date(stamp)).foregroundStyle(.orange)}
                    ForEach(t.refunds.indices,id:\.self) { i in
                        let r=t.refunds[i]
                        VStack(alignment:.leading) {
                            Text("Refund "+money(r.cents)+" · "+r.status).bold()
                            if let stamp=r.time {Text(date(stamp))}
                            if let reason=r.reason {Text(reason)}
                            if let ref=r.reference {Text(ref).textSelection(.enabled)}
                        }.font(.caption)
                    }
                    LabeledContent("Net paid",value:money(t.paid-t.refunded+t.pending)).foregroundStyle(Color.brandGold)
                    if t.paid>0 && t.fare+t.tip != t.paid {
                        LabeledContent("Fare adjustment",value:money(t.fare+t.tip-t.paid)).foregroundStyle(.orange)
                    }
                    DisclosureGroup("Payment references"){
                        if let ref=t.reference {Text(ref).font(.caption.monospaced()).textSelection(.enabled)}
                        Text("Ride "+t.id).font(.caption2).foregroundStyle(.secondary).textSelection(.enabled)
                    }
                }
                if t.refundable > 0 {
                    RefundPanel(id:t.id,refundable:t.refundable,refunded:t.refunded == 0 ? nil : t.refunded,refundStatus:t.refunds.last?.status,pending:t.resume,store:store,cash:t.method == "Cash",external:t.externalPaid == true,afterRefund:{ await load() })
                }
            }
            if loading {ProgressView()}
            else if let next {Button("Load older rides"){Task{await load(next)}}}
        }.navigationTitle(contact.name).driverSurface()
         .task {await load()}
         .refreshable {await load()}
    }
    @MainActor private func load(_ cursor:Int?=nil) async {
        guard !loading else {return}
        loading=true; problem=""
        defer {loading=false}
        do {
            var args:[String:Any]=["phone":contact.number]
            if let cursor { args["before"]=cursor }
            let page=try await store.dispatchRequest("transactions",args,as:Page.self)
            entries=(cursor == nil ? [] : entries)+page.entries
            next=page.next
        } catch {problem=error.localizedDescription}
    }
}
