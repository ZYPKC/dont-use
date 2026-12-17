import Foundation
import SwiftUI
import MapKit
import MediaPlayer
import MusicKit
import Security
import CoreLocation
import UserNotifications

struct Track: Decodable {
    let id: String
    let title: String
    let artist: String
    let artwork:String?
    let durationMs:Double?
    let qid: String?
    let num: Int?
}
struct PassengerMessage: Decodable {
    let driver: Bool
    let text: String
    let time: Double
}
struct PendingRefund: Decodable { let cents: Int }
struct PaymentFailure: Decodable, Identifiable {
    let id, reason: String
    let amount: Int
    let time: Double
}
struct Pickup: Decodable, Identifiable {
    let history:RideHistory?
    let routeVersion,originalPrice:Int?
    let overrideFare:Bool?
    var routeKey:String {id+":"+String(routeVersion ?? 0)}
    let paymentFailures: [PaymentFailure]?
    let id, name, from, to, phone, email, status: String
    let count, minutes, fare, tip: Int
    let paid: Bool
    let cash,deferred,direct,walkUp: Bool?
    let captured, refunded: Int?
    let refundStatus: String?
    let refundRequest: PendingRefund?
    let externalPaid:Bool?
    let paymentLabel:String?
    let cashReceived: Double?
    var refundable: Int { (captured ?? (fare + tip)) - (refunded ?? 0) }
    let paymentURL:String?
    let series: String?
    let legCount: Int?
    var payment: String { refunded != nil ? (refundable == 0 ? "Full refund" : "Partial refund") : externalPaid == true ? "Paid · "+(paymentLabel ?? "External") : direct == true && !paid ? "Collect at pickup" : cash == true ? (paid ? "Cash received":"Cash due") : paid ? "Paid" : deferred == true ? "Due on pickup day":"Unpaid"}
    var approval: String {cash == true ? "Approve for cash" : series != nil ? "Approve series · first charge "+amount : "Approve and charge "+amount}
    let time: Double
    let arrival: Double?
    let stops: [String]
    let messages: [PassengerMessage]
    var date: Date { Date(timeIntervalSince1970: time / 1000) }
    var amount: String { rideMoney(fare+tip) }
}
struct RidePreference: Decodable {
    let num:Int
    let emoji,title,detail:String
    let climateID:String?
}
struct Snapshot: Decodable {
    let rideRequests:[RidePreference]?
    let epoch: String
    let paused, disabled, service: Bool
    let queue: [Track]
    let people: [Int]
    let now: Track?
    let parkedQid:String?
    let songs: [Track]?
}
struct FareQuote:Decodable {
    let geometry:[[[Double]]]
    let miles:Double
    let total,minutes:Int
    let standing:Bool
    var amount:String {rideMoney(total)}
}
struct TripList: Decodable { let trips: [Pickup] }
enum Vault {
    static let query: [String:Any] = [kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:"com.zypkcr-d.driver",kSecAttrAccount as String:"dispatch-v1"]
    static func read() -> String {
        var q=query
        q[kSecReturnData as String]=true
        var ref: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary,&ref)==errSecSuccess,let data=ref as? Data else { return "" }
        return String(decoding:data,as:UTF8.self)
    }
    static func save(_ key:String) {
        SecItemDelete(query as CFDictionary)
        if key.isEmpty { return }
        var q=query
        q[kSecValueData as String]=Data(key.utf8)
        q[kSecAttrAccessible as String]=kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        SecItemAdd(q as CFDictionary,nil)
    }
}
struct DriverContact: Decodable, Identifiable {
    var id="",name="",phone="",email="",address="",notes="",revision=""
    var number:String { String(phone.filter { $0.isNumber }.suffix(10)) }
}
struct ContactList: Decodable {let contacts:[DriverContact];let hidden:[String]?}
@MainActor
final class DispatchStore: NSObject, ObservableObject {
    static let shared=DispatchStore()
    @Published var pickupScreen:PickupPresentation?
    @Published var departureDate:Date?
    @Published var approachRoute:RoadPath?
    @Published var approachTarget:CLLocationCoordinate2D?
    @Published var departureText=""
    @Published var alertWarning=""
    @Published var tripsLoaded=false
    var shownPickup=""
    var tappedPickup:String?
    var visiblePickup:String?
    var departureID:String?
    @Published var hiddenCustomers=Set<String>()
    @Published var contacts:[DriverContact]=[]
    @Published var contactError=""
    @Published var snapshot: Snapshot?
    @Published var error=""
    @Published var musicNotice=""
    @Published var songs:[Track]=[]
    @Published var routeNotice=""
    @Published var trips:[Pickup]=[] {
        didSet {
            for ride in trips where ["on the way","arrived","riding"].contains(ride.status) {
                guard let previous=oldValue.first(where:{$0.id==ride.id}), previous.routeKey != ride.routeKey else {continue}
                let detail=ride.history?.edits?.last?.detail ?? ride.to
                routeNotice=ride.name+" · "+ride.amount+"\n"+detail
            }
        }
    }
    @Published var busy=false
    @Published var connected=false
    private let locator=CLLocationManager()
    private var key=Vault.read()
    var pushDevice=""
    private var registeredPush=""
    private func syncPush() async {
        guard connected,!pushDevice.isEmpty,registeredPush != pushDevice else{return}
        let token=pushDevice
        do {
            let _ = try await dispatchRequest("registerPush",["token":token],as:[String:Bool].self)
            if connected {registeredPush=token}
        } catch {self.error="Could not register for push alerts. Retrying."}
    }
    func pickupHere() async -> String? {
        if locator.authorizationStatus == .notDetermined {
            locator.requestWhenInUseAuthorization()
            for _ in 0..<80 {
                if locator.authorizationStatus != .notDetermined { break }
                try? await Task.sleep(for:.milliseconds(150))
            }
        }
        guard locator.authorizationStatus == .authorizedWhenInUse || locator.authorizationStatus == .authorizedAlways else {return nil}
        let sensor=CLLocationManager()
        sensor.desiredAccuracy=kCLLocationAccuracyBest
        sensor.startUpdatingLocation()
        defer {sensor.stopUpdatingLocation()}
        for _ in 0..<50 {
            if let fix=sensor.location,fix.horizontalAccuracy>=0,fix.horizontalAccuracy<80,abs(fix.timestamp.timeIntervalSinceNow)<20 {
                let marks=try? await CLGeocoder().reverseGeocodeLocation(fix)
                if let address=marks?.first, let road=address.thoroughfare, let number=address.subThoroughfare {
                    return ([number+" "+road]+[address.locality,address.administrativeArea,address.postalCode].compactMap{$0}).joined(separator:", ")
                }
                return String(fix.coordinate.latitude)+","+String(fix.coordinate.longitude)
            }
            try? await Task.sleep(for:.milliseconds(150))
        }
        return nil
    }
    func shareLocation() async {
        guard let trip=trips.first(where:{["on the way","arrived","riding"].contains($0.status)}) else {
            locator.stopUpdatingLocation()
            return
        }
        if locator.authorizationStatus == .notDetermined {locator.requestWhenInUseAuthorization();return}
        guard locator.authorizationStatus == .authorizedWhenInUse || locator.authorizationStatus == .authorizedAlways else {return}
        locator.desiredAccuracy=kCLLocationAccuracyBest
        locator.allowsBackgroundLocationUpdates=true
        locator.showsBackgroundLocationIndicator=true
        locator.startUpdatingLocation()
        guard let fix=locator.location,abs(fix.timestamp.timeIntervalSinceNow)<15,fix.horizontalAccuracy>=0,fix.horizontalAccuracy<=50 else{return}
        await call("gps",["trip":trip.id,"lat":fix.coordinate.latitude,"lon":fix.coordinate.longitude])
    }
    private var identity="",epoch="",heard=false,wasPlaying=false
    private var lastPause:Bool?
    private var pendingFinish:String?
    private var observing:Task<Void,Never>?
    private var parkedPosition:(id:String,seconds:Double)?
    private var lastPosition:Double=0
    private var trackLength:Double=0
    private var sawItem=false
    private var finishInFlight=false
    @Published var progress:Double=0
    private var tick=0
    private let personal=MPMusicPlayerController.systemMusicPlayer
    private let guest=MPMusicPlayerController.applicationMusicPlayer
    override init() {
        super.init()
        UNUserNotificationCenter.current().delegate=self
        guest.beginGeneratingPlaybackNotifications()
        NotificationCenter.default.addObserver(self,selector:#selector(changed),name:.MPMusicPlayerControllerNowPlayingItemDidChange,object:guest)
        NotificationCenter.default.addObserver(self,selector:#selector(changed),name:.MPMusicPlayerControllerPlaybackStateDidChange,object:guest)
    }
    func authorize() async {
        let status=await MusicAuthorization.request()
        musicNotice=status == .authorized ? "" : "Allow Media & Apple Music in Settings to play requests."
        if status == .authorized, let state=snapshot { sync(state) }
    }
    func connect(_ value:String) async {
        key=value.trimmingCharacters(in:.whitespacesAndNewlines)
        guard !key.isEmpty else {error="Enter the driver access code.";return}
        await call("state")
        if connected {
            Vault.save(key)
            if (try? await UNUserNotificationCenter.current().requestAuthorization(options:[.alert,.sound])) == true {
                UIApplication.shared.registerForRemoteNotifications()
            }
            await authorize()
        }
    }
    func signOut() {
        if !pushDevice.isEmpty {
            UIApplication.shared.unregisterForRemoteNotifications()
            var request=URLRequest(url:URL(string:"https://zypkc.com/api")!)
            request.httpMethod="POST"
            request.setValue(key,forHTTPHeaderField:"X-Driver-Key")
            request.setValue("application/json",forHTTPHeaderField:"Content-Type")
            request.httpBody=try? JSONSerialization.data(withJSONObject:["op":"removePush","token":pushDevice])
            URLSession.shared.dataTask(with:request).resume()
            pushDevice="";registeredPush=""
        }
        clearPickupAlert();pendingEnd=nil;tripsLoaded=false;pickupScreen=nil;tappedPickup=nil;shownPickup=""
        locator.stopUpdatingLocation();Vault.save("");key="";connected=false;contacts=[];trips=[];songs=[];snapshot=nil;reset()
    }
    private var monitoring=false
    func loop() async {
        guard !monitoring else{return}
        monitoring=true
        defer {monitoring=false}
        if !key.isEmpty { await connect(key) }
        while !Task.isCancelled {
            if connected && !busy {
                if let session=pendingEnd,!endingRide {
                    await call("state")
                    if snapshot?.epoch==session {await call("end",["epoch":session])}
                } else if pendingFinish != nil {await finishTrack()}
                else {await call("state")}
                if tick % 5 == 0 {await syncPush()}
                if tick % 30 == 0 {await call("due")}
                let active=trips.contains{["on the way","arrived","riding"].contains($0.status)}
                if tick % (active ? 2 : 4) == 0 {await call("trips");await shareLocation()}
                tick+=1
            }
            try? await Task.sleep(for:.seconds(2))
        }
    }
    func dispatchRequest<T:Decodable>(_ op:String,_ fields:[String:Any],as type:T.Type) async throws -> T {
        var request=URLRequest(url:URL(string:"https://zypkc.com/api")!)
        request.httpMethod="POST"
        request.timeoutInterval=35
        request.setValue("application/json",forHTTPHeaderField:"Content-Type")
        request.setValue(key,forHTTPHeaderField:"X-Driver-Key")
        var data=fields
        data["op"]=op
        request.httpBody=try JSONSerialization.data(withJSONObject:data)
        let (bytes,response)=try await URLSession.shared.data(for:request)
        guard (response as? HTTPURLResponse)?.statusCode==200 else{
            let problem=try? JSONSerialization.jsonObject(with:bytes) as? [String:Any]
            throw NSError(domain:"ZYPKC",code:1,userInfo:[NSLocalizedDescriptionKey:problem?["error"] as? String ?? "Check your connection and try again."])
        }
        return try JSONDecoder().decode(type,from:bytes)
    }
    private var pendingEnd:String?
    private var endingRide=false
    func endRide(_ id:String?,session:String) async {
        guard !endingRide,let state=snapshot,state.epoch==session else{return}
        endingRide=true
        defer {endingRide=false}
        if let id {
            guard trips.contains(where:{$0.id==id && $0.status=="riding"}) else{return}
            await call("status",["trip":id,"status":"completed"])
            guard trips.contains(where:{$0.id==id && $0.status=="completed"}) else{return}
        } else if state.people.isEmpty { return }
        if state.service {
            pendingEnd=session
            await call("end",["epoch":session])
        }
    }
    func call(_ op:String,_ args:[String:Any]=[:]) async {
        if busy && op=="state" {return}
        while busy {do {try await Task.sleep(for:.milliseconds(100))} catch {return}}
        busy=true
        let contactRequest = op=="contacts" || op=="saveContact"
        if contactRequest {contactError=""}
        defer {busy=false}
        var req=URLRequest(url:URL(string:"https://zypkc.com/api")!)
        req.httpMethod="POST"
        req.timeoutInterval=["status","addPlaylist"].contains(op) ? 60 : 14
        req.setValue("application/json",forHTTPHeaderField:"Content-Type")
        req.setValue(key,forHTTPHeaderField:"X-Driver-Key")
        var body=args
        body["op"]=op
        body["epoch"]=(args["epoch"] as? String) ?? snapshot?.epoch ?? ""
        do {
            req.httpBody=try JSONSerialization.data(withJSONObject:body)
            let (data,response)=try await URLSession.shared.data(for:req)
            let status=(response as? HTTPURLResponse)?.statusCode
            guard status == 200 else {
                if status == 401 {signOut()}
                if status == 400 && op=="finished" {pendingFinish=nil}
                let details=try? JSONSerialization.jsonObject(with:data) as? [String:Any]
                error=details?["error"] as? String ?? "Service unavailable. Retrying."
                if contactRequest {contactError=error}
                return
            }
            if op=="gps" || op=="due" {return}
            if contactRequest {
                let directory=try JSONDecoder().decode(ContactList.self,from:data)
                contacts=directory.contacts
                hiddenCustomers=Set(directory.hidden ?? [])
            } else if ["trips","deleteRide","message","status","cancel","request","cash","rate","checkPayment","pickupCheckout","closePayment","editPrice","markPaid","refund","chargeSaved"].contains(op) {
                trips=try JSONDecoder().decode(TripList.self,from:data).trips.sorted{$0.time<$1.time}
                tripsLoaded=true
                if op=="status" || op=="cancel" {locator.stopUpdatingLocation()}
            } else {
                let state=try JSONDecoder().decode(Snapshot.self,from:data)
                snapshot=state;connected=true
                if op=="search"{songs=state.songs ?? []}
                if op=="add"{songs=[]}
                if op=="finished"{pendingFinish=nil}
                sync(state)
            }
            if op != "state" && op != "trips" {error=""}
        } catch {self.error=error.localizedDescription;if contactRequest {contactError=self.error}}
    }
    private func reset() {
        observing?.cancel();progress=0
        pendingFinish=nil;identity="";lastPause=nil;heard=false
        guest.stop()
        if wasPlaying {personal.play()}
        wasPlaying=false
    }
    private func sync(_ s:Snapshot) {
        if s.parkedQid==identity && !identity.isEmpty {
            parkedPosition=(identity,lastPosition)
        }
        if !s.service {parkedPosition=nil}
        if let session=pendingEnd {
            if s.epoch==session {reset();return}
            pendingEnd=nil
        }
        if s.epoch != epoch {if !epoch.isEmpty {reset()};epoch=s.epoch}
        UIApplication.shared.isIdleTimerDisabled=s.service
        guard let track=s.now,let q=track.qid else {
            if !identity.isEmpty {observing?.cancel();progress=0;pendingFinish=nil;identity="";heard=false;lastPause=nil;guest.stop()}
            return
        }
        guard MusicAuthorization.currentStatus == .authorized else {musicNotice="Enable Apple Music for playback.";return}
        if q != identity {
            if personal.playbackState == .playing {wasPlaying=true;personal.pause()}
            identity=q;heard=false;lastPause=nil;pendingFinish=nil
            observing?.cancel()
            lastPosition=0;progress=0;sawItem=false;trackLength=(track.durationMs ?? 0)/1000
            guest.setQueue(with:[track.id])
            let resume=parkedPosition?.id==q ? parkedPosition?.seconds : nil
            if s.parkedQid==nil {parkedPosition=nil}
            observing=Task { [weak self] in
                var seek=resume
                while !Task.isCancelled {
                    do {try await Task.sleep(for:.milliseconds(400))} catch {return}
                    guard let self,self.identity==q else{return}
                    if let seconds=seek,seconds>0,self.guest.playbackState == .playing,
                       self.guest.nowPlayingItem?.playbackStoreID==track.id {
                        self.guest.currentPlaybackTime=seconds
                        seek=nil
                    }
                    self.checkPlayback()
                }
            }
            guest.repeatMode = .none
        }
        if lastPause != s.paused {
            lastPause=s.paused
            if s.paused {guest.pause()} else {guest.play()}
        }
    }
    func retryAudio(){identity="";if let s=snapshot {sync(s)}}
    @objc private func changed() {
        Task { [weak self] in self?.checkPlayback() }
    }
    private func checkPlayback(){
        guard !identity.isEmpty, lastPause==false,pendingFinish==nil else{return}
        let item=guest.nowPlayingItem
        let state=guest.playbackState
        let time=guest.currentPlaybackTime
        if item != nil {sawItem=true}
        if let active=item,active.playbackDuration>0 {
            trackLength=active.playbackDuration
        }
        let position=max(lastPosition,time.isFinite ? time : 0)
        let nearEnd=trackLength>0 && position>=max(trackLength-2,trackLength*0.9)
        let endedWithoutItem = heard && sawItem && item == nil && nearEnd
        if state == .playing && !endedWithoutItem {
            if time.isFinite && time>0 {
                heard=true
                lastPosition=time
                if trackLength>0 {progress=min(1,time/trackLength)}
            }
            return
        }
        guard heard, endedWithoutItem || state == .stopped || (state == .paused && (nearEnd || (sawItem && item == nil))) else{return}
        pendingFinish=identity
        Task {await finishTrack()}
    }
    private func finishTrack() async {
        guard !finishInFlight,let q=pendingFinish,q==identity else{return}
        finishInFlight=true
        defer{finishInFlight=false}
        await call("finished",["qid":q])
    }
}
