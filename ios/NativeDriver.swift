import SwiftUI
import MapKit
import CoreImage.CIFilterBuiltins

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
            }.environmentObject(store).preferredColorScheme(.dark).tint(.yellow)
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
                Text("ZYPKC").font(.largeTitle.bold()).foregroundStyle(.yellow)
                Cover()
                Text("Welcome, Brent.").font(.title.bold())
                SecureField("Driver access code",text:$code).textFieldStyle(.roundedBorder).textInputAutocapitalization(.never).autocorrectionDisabled()
                Button("Connect to zypkc.com"){Task{await store.connect(code)}}.buttonStyle(.borderedProminent).disabled(store.busy)
                Text("Your code is saved in this iPhone’s Keychain.").foregroundStyle(.secondary)
            }.padding(24)
        }
    }
}
struct CarView: View {
    @EnvironmentObject var store:DispatchStore
    @State private var term=""
    @State private var ending=false
    var body: some View {
        NavigationStack {
            List {
                if let s=store.snapshot {
                    Section {
                        if !s.service { Cover() }
                        HStack {
                            Button(s.service ? "End Service":"Start Service") {Task{await store.call("service")}}.buttonStyle(.borderedProminent)
                            Spacer()
                            if s.service { Button("End Ride",role:.destructive){ending=true}.buttonStyle(.bordered) }
                        }
                        if !store.musicNotice.isEmpty { Button(store.musicNotice){Task{await store.authorize()}} }
                    }
                    if s.service {
                        Section("Now playing") {
                            if let t=s.now {
                                Text(t.title).font(.title2.bold())
                                Text(t.artist)
                                HStack {
                                    Button(s.paused ? "Play":"Pause"){Task{await store.call("pause",["qid":t.qid ?? ""])}}
                                    Button("Skip"){Task{await store.call("skip",["qid":t.qid ?? ""])}}
                                    Button("Retry audio"){store.retryAudio()}
                                }.buttonStyle(.bordered)
                            } else {Text("Waiting for song requests")}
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
                        Section("Apple Music") {
                            TextField("Song or artist",text:$term).submitLabel(.search).onSubmit{Task{await store.call("search",["term":term])}}
                            Button("Search"){Task{await store.call("search",["term":term])}}
                            ForEach(store.songs,id:\.id){t in
                                Button(t.title+" · "+t.artist){Task{await store.call("add",["id":t.id])}}
                            }
                        }
                    }
                }
            }.navigationTitle("ZYPKC Driver")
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
                if store.trips.isEmpty {Text("No ride requests yet.")}
                ForEach(store.trips) { t in
                    NavigationLink(destination:TripScreen(id:t.id)) {
                        VStack(alignment:.leading,spacing:5){
                            Text(t.date.formatted()).font(.headline)
                            Text(t.name+" · "+t.status).foregroundStyle(.yellow)
                            Text(t.from+" → "+t.to)
                            Text(t.amount+(t.paid ? " · Paid":" · Unpaid"))
                        }
                    }
                }
            }.navigationTitle("Schedule").refreshable{await store.call("trips")}
        }
    }
}
struct PeopleView: View {
    @EnvironmentObject var store:DispatchStore
    var body: some View {
        NavigationStack {
            List {
                if store.trips.isEmpty {Text("Customers appear here when they request a ride.")}
                ForEach(Dictionary(grouping:store.trips,by:\.phone).keys.sorted(),id:\.self){phone in
                    if let t=store.trips.first(where:{$0.phone==phone}){
                        Section(t.name) {
                            Link(phone,destination:URL(string:"tel:"+phone)!)
                            Text(t.email)
                            ForEach(store.trips.filter{$0.phone==phone}){r in
                                NavigationLink(r.date.formatted()+" · "+r.status,destination:TripScreen(id:r.id))
                            }
                        }
                    }
                }
            }.navigationTitle("Customers")
        }
    }
}
struct TripScreen: View {
    let id:String
    @EnvironmentObject var store:DispatchStore
    @State var text=""
    @State var confirm=false
    @State var mapItem:MKMapItem?
    var body: some View {
        List {
            if let t=store.trips.first(where:{$0.id==id}){
                Section(t.status.uppercased()){
                    Text(t.date.formatted())
                    Text(t.name+" · \(t.count) passenger(s)")
                    Link(t.phone,destination:URL(string:"tel:"+t.phone)!)
                    Text(t.amount+(t.paid ? " · Paid":" · Unpaid"))
                    Text(([t.from]+t.stops+[t.to]).joined(separator:" → "))
                    if let item=mapItem {
                        Map {Marker("Next destination",coordinate:item.placemark.coordinate);UserAnnotation()}.frame(height:200)
                        Button("Navigate in Apple Maps"){item.openInMaps(launchOptions:[MKLaunchOptionsDirectionsModeKey:MKLaunchOptionsDirectionsModeDriving])}
                    }
                }.task(id:t.status) {
                    let search=MKLocalSearch.Request()
                    search.naturalLanguageQuery=t.status=="riding" ? t.to:t.from
                    mapItem=try? await MKLocalSearch(request:search).start().mapItems.first
                }
                Section("Ride controls"){
                    if t.status=="pending" {
                        Button("Approve and charge "+t.amount){confirm=true}
                        Button("Decline",role:.destructive){change("declined")}
                    }
                    if t.status=="approved" { Button("Head to pickup"){change("on the way")} }
                    if t.status=="on the way" {Button("Arrived"){change("arrived")}}
                    if t.status=="arrived" {Button("Start Ride"){change("riding")}.disabled(!t.paid)}
                    if t.status=="riding" {Button("Complete ride"){change("completed")}}
                }.confirmationDialog("Charge "+t.amount+" and approve?",isPresented:$confirm,titleVisibility:.visible){
                    Button("Approve and charge"){change("approved")}
                }
                Section("Messages") {
                    ForEach(t.messages.indices,id:\.self){i in
                        Text((t.messages[i].driver ? "You: ":"Rider: ")+t.messages[i].text)
                    }
                    TextField("Reply",text:$text)
                    Button("Send"){let reply=text;Task{await store.call("message",["trip":id,"text":reply]);if store.error.isEmpty{text=""}}}.disabled(text.isEmpty)
                }
            }
        }.navigationTitle("Ride details")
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
            }.navigationTitle("Settings")
        }
    }
    func qr(_ f:CIFilter & CIQRCodeGenerator)->UIImage? {
        f.message=Data("https://zypkc.com/scan".utf8)
        guard let ci=f.outputImage,let cg=CIContext().createCGImage(ci,from:ci.extent) else {return nil}
        return UIImage(cgImage:cg)
    }
}
