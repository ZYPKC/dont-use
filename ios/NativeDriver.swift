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
            .toolbarBackground(Color.plum,for:.navigationBar,.tabBar)
            .toolbarBackground(.visible,for:.navigationBar,.tabBar)
            .tint(Color.brandGold)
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
                        if !s.service { Cover() }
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
                    if s.service {
                        Section("Now playing") {
                            if let t=s.now {
                                Text(t.title).font(.title2.bold()).foregroundStyle(Color.white)
                                Text(t.artist)
                                HStack {
                                    Button(s.paused ? "Play":"Pause"){Task{await store.call("pause",["qid":t.qid ?? ""])}}
                                    Button("Skip"){Task{await store.call("skip",["qid":t.qid ?? ""])}}
                                    Button("Retry audio"){store.retryAudio()}
                                }.buttonStyle(.bordered)
                            } else {Text("Waiting for song requests").foregroundStyle(Color.brandGold)}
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
                                    Text(t.title+" · "+t.artist)
                                    HStack{
                                        Button("Move up"){Task{await store.call("up",["qid":t.qid ?? ""])}}
                                        Button("Remove",role:.destructive){Task{await store.call("remove",["qid":t.qid ?? ""])}}
                                    }.buttonStyle(.bordered)
                                }
                            }
                        }
                    }
                }
            }.driverSurface().navigationTitle("ZYPKC Driver")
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
                NavigationLink("Prepare a route",destination:RouteBuilder())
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
struct MusicResults: Decodable {
    var songs:[Track]
    var playlists:[Track]
}
struct MusicSearch: View {
    @FocusState private var focused:Bool
    @EnvironmentObject var store:DispatchStore
    @Binding var term:String
    @State private var matches=MusicResults(songs:[],playlists:[])
    @State private var note=""
    @State private var adding=false
    var body:some View {
        Section("Apple Music") {
            TextField("Song, artist or playlist",text:$term)
                .focused($focused).onAppear{focused=true}
                .autocorrectionDisabled()
                .task(id:term){await search(term)}
            if term.trimmingCharacters(in:.whitespacesAndNewlines).count>=2 && !note.isEmpty { Text(note).font(.caption) }
        }
        if term.trimmingCharacters(in:.whitespacesAndNewlines).count>=2 && !matches.playlists.isEmpty {
            Section("Apple Music playlists") {
                ForEach(matches.playlists,id:\.id){p in
                    Button {queue(p,"addPlaylist")} label:{
                        Label(p.title+" · "+p.artist,systemImage:"music.note.list")
                    }.disabled(adding || store.snapshot?.service != true)
                }
            }
        }
        if term.trimmingCharacters(in:.whitespacesAndNewlines).count>=2 && !matches.songs.isEmpty {
            Section("Songs") {
                ForEach(matches.songs,id:\.id){t in
                    Button(t.title+" · "+t.artist){queue(t,"add")}.disabled(adding || store.snapshot?.service != true)
                }
            }
        }
    }
    func queue(_ item:Track,_ op:String) {
        focused=false
        adding=true
        Task {
            await store.call(op,["id":item.id])
            if store.error.isEmpty {term=""}
            adding=false
        }
    }
    func search(_ input:String) async {
        matches=MusicResults(songs:[],playlists:[])
        note=""
        let query=input.trimmingCharacters(in:.whitespacesAndNewlines)
        guard query.count>=2 else{return}
        do {
            try await Task.sleep(for:.milliseconds(260))
            note="Searching Apple Music…"
            var request=URLRequest(url:URL(string:"https://zypkc.com/api")!)
            request.httpMethod="POST"
            request.setValue("application/json",forHTTPHeaderField:"Content-Type")
            request.setValue(UUID().uuidString.lowercased(),forHTTPHeaderField:"X-Rider")
            request.httpBody=try JSONEncoder().encode(["op":"catalog","term":query])
            let (data,_)=try await URLSession.shared.data(for:request)
            guard !Task.isCancelled,term==input else{return}
            matches=try JSONDecoder().decode(MusicResults.self,from:data)
            note=matches.playlists.isEmpty && matches.songs.isEmpty ? "No matches" : "Tap a song or playlist to add it."
        } catch {if !Task.isCancelled && term==input {note="Music search unavailable. Try again."}}
    }
}
struct PeopleView: View {
    @EnvironmentObject var store:DispatchStore
    @State private var editing:DriverContact?
    @State private var filter=""
    var directory:[DriverContact] {
        var byPhone=[String:DriverContact]()
        for t in store.trips {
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
                        NavigationLink("Prepare ride",destination:RouteBuilder(pickup:c.address))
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
                    Link(t.phone,destination:URL(string:"tel:"+t.phone)!)
                    Text(t.amount+" · "+t.payment)
                    Text(([t.from]+t.stops+[t.to]).joined(separator:" → "))
                    if let item=mapItem {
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
                Section("Ride controls"){
                    if t.status=="pending" {
                        if let count=t.legCount {Text("Series of "+String(count)+" rides. Approve from the earliest pickup. Later fares are due on each pickup day.")}
                        Button(t.approval){confirm=true}
                        Button("Decline",role:.destructive){change("declined")}
                    }
                    if t.status=="approved" { Button("Head to pickup"){change("on the way")}.disabled(!t.paid && t.cash != true) }
                    if t.status=="charging" {Button("Check payment"){change("approved")}}
                    if t.status=="payment required" {Text("Payment failed. Ask for a new booking before departure.")}
                    if t.status=="arrived" && t.cash == true && !t.paid {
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
                if ["pending","approved","arrived","on the way","payment required"].contains(t.status) && !(t.cash == true && t.paid) {
                    Button("Cancel ride",role:.destructive){cancelRide=true}
                    .confirmationDialog("Cancel and refund any card payment?",isPresented:$cancelRide,titleVisibility:.visible){
                        Button("Cancel and refund",role:.destructive){Task{await store.call("cancel",["trip":id])}}
                    }
                }
                Section("Standing fare for this rider") {
                    Text("Future trips between these addresses in either direction. Enter 0 to return to mileage pricing.")
                    TextField("Price in dollars",text:$price).keyboardType(.decimalPad)
                    Button("Save standing fare"){
                        if let value=Double(price),value>=0,value<=10000 {
                            Task{await store.call("rate",["trip":id,"cents":Int((value*100).rounded())]);price=""}
                        }
                    }
                }
                Section("Messages") {
                    ForEach(t.messages.indices,id:\.self){i in
                        Text((t.messages[i].driver ? "You: ":"Rider: ")+t.messages[i].text)
                    }
                    TextField("Reply",text:$text)
                    Button("Send"){let reply=text;Task{await store.call("message",["trip":id,"text":reply]);if store.error.isEmpty{text=""}}}.disabled(text.isEmpty)
                }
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
struct RouteBuilder: View {
    @State var pickup=""
    @State var destination=""
    @State var stops:[String]=[]
    @State var time=Date().addingTimeInterval(3600)
    var link:URL? {
        let f=DateFormatter()
        f.locale=Locale(identifier:"en_US_POSIX")
        f.timeZone=TimeZone(identifier:"America/Chicago")
        f.dateFormat="yyyy-MM-dd'T'HH:mm"
        let data:[String:Any]=["from":pickup,"to":destination,"stops":stops,"pickup":f.string(from:time),"count":"1"]
        guard let json=try? JSONSerialization.data(withJSONObject:data),let fragment=String(decoding:json,as:UTF8.self).addingPercentEncoding(withAllowedCharacters:.alphanumerics) else{return nil}
        return URL(string:"https://zypkc.com/book#"+fragment)
    }
    var body:some View {
        Form {
            Section("Route") {
                AddressPicker(label:"Pickup",value:$pickup)
                ForEach(stops.indices,id:\.self){i in AddressPicker(label:"Stop",value:$stops[i])}
                if stops.count<8 {Button("Add stop"){stops.append("")}}
                if !stops.isEmpty {Button("Remove last stop"){stops.removeLast()}}
                AddressPicker(label:"Destination",value:$destination)
                DatePicker("Pickup time",selection:$time)
            }
            if let url=link,!pickup.isEmpty,!destination.isEmpty,!stops.contains("") {
                Section("Rider reviews the route and supplies payment"){
                    ShareLink(item:url){Label("Share private booking link",systemImage:"square.and.arrow.up")}
                }
            }
        }.driverSurface().navigationTitle("Prepare route")
    }
}
