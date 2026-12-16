import SwiftUI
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
        String(format:"$%.2f",Double(cents)/100)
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
@main
struct ZYPKCApp: App {
    @StateObject var store=DispatchStore()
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
            }.environmentObject(store).preferredColorScheme(.dark).tint(Color.brandGold)
            .task { await store.loop() }
            .overlay(alignment:.top) {
                if !store.error.isEmpty {
                    Button {store.error=""} label:{ Text(store.error+"   ×").font(.callout).padding().background(.red,in:RoundedRectangle(cornerRadius:12)).foregroundStyle(.white) }
                }
            }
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
struct DriverBanner: View {
    let active: Bool
    var body: some View {
        VStack(spacing:10) {
            HStack {
                HStack(spacing:0) {
                    Text("ZYP").foregroundStyle(.white)
                    Text("KC").foregroundStyle(Color.brandGold)
                }.font(.system(size:25,weight:.black,design:.rounded))
                Spacer()
                HStack(spacing:6) {
                    Circle().fill(active ? Color.green : Color.gray).frame(width:8,height:8)
                    Text(active ? "On duty" : "Off duty").font(.caption.bold())
                }.padding(.horizontal,12).padding(.vertical,7).background(Color.panel,in:Capsule())
            }
            ZStack(alignment:.bottomLeading) {
                GeometryReader { frame in
                    Image("brent").resizable().scaledToFill()
                        .frame(width:frame.size.width,height:frame.size.height,alignment:.center).clipped()
                }
                LinearGradient(colors:[.clear,Color.black.opacity(0.85)],startPoint:.center,endPoint:.bottom)
                Text("Driver Brent").font(.system(size:24,weight:.heavy,design:.rounded))
                    .foregroundStyle(Color.white).padding(14)
            }.frame(height:155).clipShape(RoundedRectangle(cornerRadius:20,style:.continuous))
        }
    }
}
struct CarView: View {
    @EnvironmentObject var store:DispatchStore
    @State private var term=""
    @State private var searching=false
    @State private var ending=false
    var body: some View {
        NavigationStack {
            List {
                if let s=store.snapshot {
                    Section {
                        DriverBanner(active:s.service)
                            .listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
                    }
                    Section {
                        HStack {
                            Button(s.service ? "End Service":"Start Service") {Task{await store.call("service")}}.buttonStyle(.borderedProminent).foregroundStyle(Color.plum).fontWeight(.semibold)
                            Spacer()
                            if s.service { Button("End Ride",role:.destructive){ending=true}.buttonStyle(.bordered) }
                        }
                        if !store.musicNotice.isEmpty { Button(store.musicNotice){Task{await store.authorize()}} }
                        Button {searching=true} label:{
                            Label("Search Music",systemImage:"magnifyingglass").frame(maxWidth:.infinity)
                        }.buttonStyle(.borderedProminent).foregroundStyle(Color.plum).fontWeight(.semibold)
                    }.listRowBackground(Color.panel)
                    Section {
                        if let ride=store.trips.first(where:{["on the way","arrived","riding"].contains($0.status)}) {
                            NavigationLink(ride.name+" · "+ride.amount,destination:TripScreen(id:ride.id))
                        }
                        NavigationLink(destination:RouteBuilder(walkUp:true)) {
                            Label("Walk-up Ride",systemImage:"figure.walk").font(.headline)
                        }
                    }
                    if s.service {
                        Section("Now playing") {
                            if let t=s.now {
                                HStack(spacing:16){
                                    AlbumArt(track:t,size:92)
                                    VStack(alignment:.leading,spacing:7){
                                        Text(t.title).font(.title3.bold()).lineLimit(2)
                                        Text(t.artist).font(.subheadline).foregroundStyle(.secondary)
                                        ProgressView(value:store.progress).tint(Color.brandGold)
                                    }
                                }.padding(.vertical,8)
                                HStack {
                                    Button(s.paused ? "Play":"Pause"){Task{await store.call("pause",["qid":t.qid ?? ""])}}
                                    Button("Skip"){Task{await store.call("skip",["qid":t.qid ?? ""])}}
                                    Button("Retry audio"){store.retryAudio()}
                                }.buttonStyle(.bordered)
                            } else {Label("Ready for requests",systemImage:"waveform").font(.headline).foregroundStyle(Color.brandGold)}
                        }
                        Section("Passengers · \(s.people.count)") {
                            Button(s.disabled ? "Enable controls":"Disable passenger controls"){Task{await store.call("disable")}}
                            ForEach(s.people,id:\.self){n in
                                HStack{Text("Passenger \(n)");Spacer();Button("Disconnect",role:.destructive){Task{await store.call("kick",["num":n])}}}
                            }
                        }
                        Section("Up next") {
                            ForEach(s.queue,id:\.qid){t in
                                VStack(alignment:.leading){
                                    HStack(spacing:12){
                                        AlbumArt(track:t,size:44)
                                        VStack(alignment:.leading){Text(t.title).font(.headline);Text(t.artist).font(.caption).foregroundStyle(.secondary)}
                                    }
                                    HStack{
                                        Button("Move up"){Task{await store.call("up",["qid":t.qid ?? ""])}}
                                        Button("Remove",role:.destructive){Task{await store.call("remove",["qid":t.qid ?? ""])}}
                                    }.buttonStyle(.bordered)
                                }
                            }
                        }
                    }
                }
            }.driverSurface().listSectionSpacing(14).toolbar(.hidden,for:.navigationBar)
            .fullScreenCover(isPresented:$searching){
                NavigationStack {
                    List {
                        if store.snapshot?.service != true {Text("Start service on Drive before playing requests.")}
                        if !store.error.isEmpty {Text(store.error).foregroundStyle(.red)}
                        MusicSearch(term:$term)
                    }
                    .scrollDismissesKeyboard(.immediately)
                    .driverSurface().navigationTitle("Search Music")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {ToolbarItem(placement:.confirmationAction){Button("Done"){searching=false}}}
                }.environmentObject(store).preferredColorScheme(.dark).tint(Color.brandGold)
            }
            .confirmationDialog("Disconnect all riders and clear the queue?",isPresented:$ending,titleVisibility:.visible){
                Button("End Ride",role:.destructive){Task{await store.call("end")}}
            }
        }
    }
}
struct Schedule: View {
    @EnvironmentObject var store:DispatchStore
    var body: some View {
        NavigationStack {
            List {
                NavigationLink(destination:RouteBuilder()){Label("Schedule a ride",systemImage:"calendar.badge.plus").foregroundStyle(Color.brandGold)}
                if store.trips.isEmpty {Text("No ride requests yet.")}
                ForEach(store.trips) { t in
                    NavigationLink(destination:TripScreen(id:t.id)) {
                        VStack(alignment:.leading,spacing:5){
                            Text(t.date.formatted()).font(.headline)
                            Text(t.name+" · "+t.status).foregroundStyle(Color.brandGold)
                            Text(t.from+" → "+t.to)
                            Text(t.amount+" · "+t.payment)
                        }
                    }
                }
            }.driverSurface().navigationTitle("Schedule").refreshable{await store.call("trips")}
        }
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
struct PeopleView: View {
    @EnvironmentObject var store:DispatchStore
    @State private var editing:DriverContact?
    @State private var filter=""
    var directory:[DriverContact] {
        var byPhone=[String:DriverContact]()
        for t in store.trips where !t.phone.isEmpty {
            let item=DriverContact(id:"trip-"+t.id,name:t.name,phone:t.phone,email:t.email)
            byPhone[item.number]=item
        }
        for saved in store.contacts {byPhone[saved.number]=saved}
        return byPhone.values.filter { c in
            filter.isEmpty || (c.name+" "+c.phone+" "+c.email).localizedCaseInsensitiveContains(filter)
        }.sorted{$0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending}
    }
    var body: some View {
        NavigationStack {
            List {
                Button {editing=DriverContact()} label:{Label("Add Customer",systemImage:"person.badge.plus")}
                if directory.isEmpty {Text(filter.isEmpty ? "Save a customer before their first ride.":"No matches")}
                ForEach(directory){c in
                    Section(c.name){
                        Link(c.phone,destination:URL(string:"tel:"+c.number)!)
                        if !c.email.isEmpty {Text(c.email)}
                        if !c.address.isEmpty {Text(c.address)}
                        if !c.notes.isEmpty {Text(c.notes).foregroundStyle(.secondary)}
                        Button(c.revision.isEmpty ? "Save contact":"Edit customer"){editing=c}
                        NavigationLink("Payments & refunds",destination:CustomerLedger(contact:c))
                        NavigationLink("Schedule a ride",destination:RouteBuilder(contact:c))
                        ForEach(store.trips.filter{String($0.phone.suffix(10))==c.number}){r in
                            NavigationLink(r.date.formatted()+" · "+r.status,destination:TripScreen(id:r.id))
                        }
                    }
                }
            }.driverSurface().navigationTitle("Customers")
             .searchable(text:$filter,prompt:"Name, phone or email")
             .toolbar {ToolbarItem(placement:.topBarTrailing){Button {editing=DriverContact()} label:{Image(systemName:"plus")}.accessibilityLabel("Add Customer")}}
             .sheet(item:$editing){c in ContactEditor(item:c).environmentObject(store)}
             .task {await store.call("contacts")}
             .refreshable {await store.call("contacts");await store.call("trips")}
        }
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
            if trip.paymentURL != nil {
                Button("Check and close open checkout"){Task{await store.call("closePayment",["trip":trip.id])}}
            } else {
                Button("Mark as Paid · "+trip.amount){choosing=true}
                    .buttonStyle(.borderedProminent).foregroundStyle(Color.plum)
                    .confirmationDialog("How did they pay?",isPresented:$choosing,titleVisibility:.visible){
                        if trip.status=="arrived" && trip.stops.isEmpty { Button("Cash"){select("Cash")} }
                        ForEach(["Card","Tap to Pay","Apple Pay","Venmo","Cash App","Other"],id:\.self){method in
                            Button(method){select(method)}
                        }
                    }
                Text("Records money already received. No charge is made.").font(.footnote).foregroundStyle(.secondary)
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
    @EnvironmentObject var store:DispatchStore
    @State var text=""
    @State var confirm=false
    @State var recordCash=false
    @State var price=""
    @State var stopIndex=0
    @State var route:MKRoute?
    @State var cancelRide=false
    @State var mapItem:MKMapItem?
    var body: some View {
        List {
            if let t=store.trips.first(where:{$0.id==id}){
                Section(t.status.uppercased()){
                    Text(t.date.formatted())
                    Text(t.name+" · \(t.count) passenger(s)")
                    if !t.phone.isEmpty,let url=URL(string:"tel:"+t.phone){Link(t.phone,destination:url)}
                    Text(t.amount+" · "+t.payment)
                    Text(([t.from]+t.stops+[t.to]).joined(separator:" → "))
                    if let item=mapItem, t.walkUp != true || t.status=="riding" {
                        Map {
                            Marker("Next destination",coordinate:item.placemark.coordinate)
                            UserAnnotation()
                            if let route {MapPolyline(route.polyline).stroke(.blue,lineWidth:5)}
                        }.frame(height:220)
                        if let route {
                            Text(String(format:"%.1f mi · %.0f min",route.distance/1609.344,ceil(route.expectedTravelTime/60)))
                        }
                        Button("Navigate in Apple Maps"){item.openInMaps(launchOptions:[MKLaunchOptionsDirectionsModeKey:MKLaunchOptionsDirectionsModeDriving])}
                    }
                }.task(id:t.status+String(stopIndex)) {
                    let search=MKLocalSearch.Request()
                    search.naturalLanguageQuery=t.status=="riding" ? (t.stops+[t.to])[min(stopIndex,t.stops.count)]:t.from
                    route=nil
                    mapItem=try? await MKLocalSearch(request:search).start().mapItems.first
                    guard let target=mapItem,["on the way","arrived","riding"].contains(t.status) else{return}
                    let request=MKDirections.Request()
                    request.source=MKMapItem.forCurrentLocation()
                    request.destination=target
                    request.transportType = .automobile
                    route=try? await MKDirections(request:request).calculate().routes.first
                }
                if t.paid && t.status != "refunding" {
                    RefundPanel(id:t.id,refundable:t.refundable,refunded:t.refunded,refundStatus:t.refundStatus,pending:t.refundRequest?.cents,store:store,cash:t.cashReceived != nil,external:t.externalPaid == true)
                }
                if t.direct == true && !t.paid && ["approved","on the way","arrived"].contains(t.status) {
                    ReceivedPayment(trip:t)
                }
                Section("Ride controls"){
                    if t.status=="pending" {
                        if let count=t.legCount {Text("Series of "+String(count)+" rides. Approve from the earliest pickup. Later fares are due on each pickup day.")}
                        Button(t.approval){confirm=true}
                        Button("Decline",role:.destructive){change("declined")}
                    }
                    if t.status=="approved" { Button("Head to pickup"){change("on the way")}.disabled(!t.paid && t.cash != true && t.direct != true) }
                    if t.status=="charging" {Button("Check payment"){change("approved")}}
                    if t.status=="payment required" {Text("Payment failed. Ask for a new booking before departure.")}
                    if t.status=="arrived" && t.cash == true && t.direct != true && !t.paid {
                        Button("Record "+t.amount+" in cash"){recordCash=true}
                            .confirmationDialog("Cash received?",isPresented:$recordCash){
                                Button("Confirm cash received"){Task{await store.call("cash",["trip":id])}}
                            }
                    }
                    if t.status=="on the way" {Button("Arrived"){change("arrived")}}
                    if t.status=="arrived" {Button("Start Ride"){change("riding")}.disabled(!t.paid)}
                    if t.status=="riding" {
                        if stopIndex<t.stops.count {Button("Next destination"){stopIndex+=1}}
                        Button("Complete ride"){change("completed")}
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
                if !t.phone.isEmpty {Section("Standing fare for this rider") {
                    Text("Future trips between these addresses in either direction. Enter 0 to return to mileage pricing.")
                    TextField("Price in dollars",text:$price).keyboardType(.decimalPad)
                    Button("Save standing fare"){
                        if let value=Double(price),value>=0,value<=10000 {
                            Task{await store.call("rate",["trip":id,"cents":Int((value*100).rounded())]);price=""}
                        }
                    }
                }
                }
                if t.direct != true {Section("Messages") {
                    ForEach(t.messages.indices,id:\.self){i in
                        Text((t.messages[i].driver ? "You: ":"Rider: ")+t.messages[i].text)
                    }
                    TextField("Reply",text:$text)
                    Button("Send"){let reply=text;Task{await store.call("message",["trip":id,"text":reply]);if store.error.isEmpty{text=""}}}.disabled(text.isEmpty)
                }}
            }
        }.driverSurface().navigationTitle("Ride details")
    }
    func change(_ value:String){Task{await store.call("status",["trip":id,"status":value]);if value=="completed" && store.error.isEmpty {await store.call("end")}}}
}
struct Options: View {
    @EnvironmentObject var store:DispatchStore
    var body: some View {
        NavigationStack {
            List {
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
    var path:[CLLocationCoordinate2D] {
        quote.geometry.flatMap{$0}.compactMap { point in
            guard point.count==2 else{return nil}
            return CLLocationCoordinate2D(latitude:point[0],longitude:point[1])
        }
    }
    var body:some View {
        let points=path
        if let start=points.first,let end=points.last {
            Map(interactionModes:[]) {
                MapPolyline(coordinates:points).stroke(.purple,lineWidth:5)
                Marker("Pickup",coordinate:start).tint(.green)
                Marker("Drop-off",coordinate:end).tint(.red)
            }.frame(height:225).clipShape(RoundedRectangle(cornerRadius:16))
        }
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
    @State private var warning=""
    @State private var requestID=UUID().uuidString.lowercased()
    @State private var saved=false
    let walkUp:Bool
    @State private var collecting=false
    @State private var created=false
    @State private var locating=false
    init(contact:DriverContact=DriverContact(),walkUp:Bool=false){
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
                        ForEach(store.contacts){c in Button(c.name+" · "+c.phone){customer=c;if !walkUp {pickup=c.address}}}
                    }
                }
                TextField(walkUp ? "Rider name (optional)" : "Customer name",text:$customer.name).textContentType(.name)
                TextField(walkUp ? "Phone (optional)" : "Phone",text:$customer.phone).keyboardType(.phonePad)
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
                    Label(working ? "Please wait…":"Estimate Fare",systemImage:"map").frame(maxWidth:.infinity)
                }.buttonStyle(.borderedProminent).foregroundStyle(Color.plum)
                if let q=quote {
                    VStack(alignment:.leading,spacing:6){
                        FareMap(quote:q)
                        HStack{
                            Text("Total").font(.title3.bold())
                            Spacer()
                            Text(q.amount).font(.largeTitle.bold()).foregroundStyle(Color.brandGold)
                        }
                        if q.standing {Text("Standing fare applied")}
                    }
                }
                if !warning.isEmpty {Text(warning).foregroundStyle(.orange)}
                Button {submit(true)} label:{
                    Label(walkUp ? "Create walk-up ride" : "Schedule Ride",systemImage:walkUp ? "banknote" : "calendar.badge.plus").frame(maxWidth:.infinity)
                }.buttonStyle(.borderedProminent).foregroundStyle(Color.plum).disabled(quote==nil)
                if !walkUp {Text("Save directly to Schedule. Collect payment at pickup. No link is sent and no card is charged.").font(.footnote).foregroundStyle(.secondary)}
            }.listRowBackground(Color.panel)
        }
        .disabled(working || saved || created)
        .scrollDismissesKeyboard(.immediately)
        .driverSurface().navigationTitle(walkUp ? "Walk-up Ride" : "Schedule a ride")
        .navigationDestination(isPresented:$collecting){TripScreen(id:requestID)}
        .onChange(of:collecting){_,open in if created && !open {dismiss()}}
        .navigationBarTitleDisplayMode(.inline)
        .task{if walkUp && pickup.isEmpty && !created {await locate()};await store.call("contacts")}
        .onChange(of:inputs){_,_ in quote=nil;warning="";requestID=UUID().uuidString.lowercased()}
        .alert("Ride scheduled",isPresented:$saved){Button("Done"){dismiss()}} message:{Text(customer.name+" · "+time.formatted())}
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
                    body["total"]=quote.total
                    let reply=try await store.dispatchRequest("scheduleRide",body,as:TripList.self)
                    store.trips=reply.trips.sorted{$0.time<$1.time}
                    if walkUp {created=true;collecting=true} else {saved=true}
                }else{
                    quote=try await store.dispatchRequest("estimate",body,as:FareQuote.self)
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
        let id,name,from,to,status,method:String
        let stops:[String]
        let time:Double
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
    private func money(_ cents:Int)->String { String(format:"$%.2f",Double(cents)/100) }
    private func date(_ ms:Double)->String { Date(timeIntervalSince1970:ms/1000).formatted() }
    var body:some View {
        List {
            if !problem.isEmpty {Text(problem).foregroundStyle(.orange)}
            if entries.isEmpty && !loading && problem.isEmpty {Text("No ride transactions yet.")}
            ForEach(entries) { t in
                Section(date(t.time)+" · "+t.status) {
                    Text(([t.from]+t.stops+[t.to]).joined(separator:" → "))
                    LabeledContent("Fare",value:money(t.fare))
                    LabeledContent("Tip",value:money(t.tip))
                    LabeledContent(t.method,value:money(t.paid))
                    if let stamp=t.paidAt {Text("Received "+date(stamp)).font(.caption)}
                    if let stamp=t.failedAt {Text("Payment failed "+date(stamp)).foregroundStyle(.orange)}
                    if let ref=t.reference {Text(ref).font(.caption.monospaced()).textSelection(.enabled)}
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
                    Text("Ride "+t.id).font(.caption2).foregroundStyle(.secondary).textSelection(.enabled)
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
