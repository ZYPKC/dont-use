import SwiftUI
import MapKit
import UserNotifications

struct PickupPresentation:Identifiable { let id:String }

extension DispatchStore: UNUserNotificationCenterDelegate {
    nonisolated func userNotificationCenter(_ center:UNUserNotificationCenter, didReceive response:UNNotificationResponse) async {
        guard let id=response.notification.request.content.userInfo["pickup"] as? String else{return}
        await openFromAlert(id)
    }
    private func openFromAlert(_ id:String) {
        tappedPickup=id
        presentIfReady()
    }
    var upcoming:Pickup? {
        trips.first{$0.status=="approved" && $0.date.timeIntervalSinceNow > -900}
    }
    var departureKey:String {
        guard connected,tripsLoaded else{return ""}
        guard let ride=upcoming else{return "empty"}
        return [ride.id,String(ride.time),ride.from,String(snapshot?.service==true),String(bufferMinutes)].joined(separator:"|")
    }
    var bufferMinutes:Int {UserDefaults.standard.object(forKey:"pickupBuffer") as? Int ?? 5}
    func presentIfReady() {
        guard connected,tripsLoaded,let ride=upcoming,
              !trips.contains(where:{["on the way","arrived","riding"].contains($0.status)}) else{return}
        let token=ride.id+String(ride.time)
        let tapped=tappedPickup==ride.id
        guard tapped || (departureID==ride.id && (departureDate ?? .distantFuture)<=Date() && shownPickup != token) else{return}
        guard UIApplication.shared.applicationState == .active else{return}
        guard pickupScreen==nil || pickupScreen?.id==ride.id else{return}
        tappedPickup=nil
        shownPickup=token
        if visiblePickup != ride.id && pickupScreen == nil {pickupScreen=PickupPresentation(id:ride.id)}
    }
    func clearPickupAlert(){
        let center=UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers:["nextPickup"])
        center.removeDeliveredNotifications(withIdentifiers:["nextPickup"])
    }
    private func notifyPickup(_ ride:Pickup,at date:Date,estimated:Bool) async throws {
        let content=UNMutableNotificationContent()
        content.title=estimated ? "Time to leave for pickup" : "Check your pickup route"
        content.body="Pickup at "+ride.date.formatted(date:.omitted,time:.shortened)+". Tap to open the ride."
        content.sound = .default
        content.userInfo=["pickup":ride.id]
        let trigger=UNTimeIntervalNotificationTrigger(timeInterval:max(1,date.timeIntervalSinceNow),repeats:false)
        try await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier:"nextPickup",content:content,trigger:trigger))
    }
    func watchDeparture() async {
        guard connected,tripsLoaded else{return}
        let key=departureKey
        clearPickupAlert()
        departureID=upcoming?.id
        departureDate=nil
        departureText=""
        alertWarning=""
        guard let ride=upcoming else{return}
        let center=UNUserNotificationCenter.current()
        let authorized=(try? await center.requestAuthorization(options:[.sound,.alert])) == true
        guard !Task.isCancelled,key==departureKey else{return}
        if !authorized {alertWarning="Enable notifications for pickup alerts."}
        let gps=CLLocationManager()
        gps.desiredAccuracy=kCLLocationAccuracyHundredMeters
        gps.activityType = .automotiveNavigation
        gps.showsBackgroundLocationIndicator=true
        defer {gps.stopUpdatingLocation()}
        var target:CLLocationCoordinate2D?
        var refresh=Date.distantPast
        var lastFix:CLLocation?
        var scheduled:Date?
        var fallback=false
        var tracking=false
        let fallbackAfter=Date().addingTimeInterval(12)
        while !Task.isCancelled,key==departureKey {
            let active=UIApplication.shared.applicationState == .active
            let background=snapshot?.service==true && ride.date.timeIntervalSinceNow<6*3600
            if active && gps.authorizationStatus == .notDetermined {gps.requestWhenInUseAuthorization()}
            let enabled=gps.authorizationStatus == .authorizedAlways || gps.authorizationStatus == .authorizedWhenInUse
            if enabled && active && (!tracking || background != gps.allowsBackgroundLocationUpdates) {
                gps.allowsBackgroundLocationUpdates=background
                gps.startUpdatingLocation()
                tracking=true
            }
            if !enabled {departureText="Allow location to calculate departure."}
            else if let fix=gps.location,fix.horizontalAccuracy>=0,fix.horizontalAccuracy<=200,abs(fix.timestamp.timeIntervalSinceNow)<120 {
                let moved=(lastFix?.distance(from:fix) ?? 0)>800
                if Date()>=refresh || (moved && Date().timeIntervalSince(lastFix?.timestamp ?? .distantPast)>30) {
                    refresh=Date().addingTimeInterval(30)
                    lastFix=fix
                    do {
                        if target==nil {
                            let line=try await dispatchRequest("rideRoute",["trip":ride.id],as:RideLine.self)
                            target=line.legs.first?.first
                        }
                        guard let target else{throw URLError(.badServerResponse)}
                        let request=MKDirections.Request()
                        request.source=MKMapItem(placemark:MKPlacemark(coordinate:fix.coordinate))
                        request.destination=MKMapItem(placemark:MKPlacemark(coordinate:target))
                        request.transportType = .automobile
                        let duration:Double
                        if fix.distance(from:CLLocation(latitude:target.latitude,longitude:target.longitude))<40 {
                            duration=0
                        } else {
                            duration=try await MKDirections(request:request).calculateETA().expectedTravelTime
                        }
                        guard !Task.isCancelled,key==departureKey else{return}
                        let leave=ride.date.addingTimeInterval(-duration-Double(bufferMinutes)*60)
                        departureDate=leave
                        departureText="Leave by "+leave.formatted(date:.omitted,time:.shortened)+" · "+String(Int(ceil(duration/60)))+" min drive"
                        refresh=Date().addingTimeInterval(leave.timeIntervalSinceNow>3600 ? 300 : 60)
                        let changed=scheduled.map{$0>Date() && abs($0.timeIntervalSince(leave))>5} ?? true
                        if authorized && (fallback || changed) {
                            try await notifyPickup(ride,at:leave,estimated:true)
                            scheduled=leave
                            fallback=false
                        }
                    } catch {
                        guard !Task.isCancelled,key==departureKey else{return}
                        if departureDate==nil {departureText="Unable to estimate drive time. Retrying…"}
                        else if scheduled==nil {alertWarning="Pickup alert unavailable."}
                    }
                }
            } else if departureDate==nil {departureText="Waiting for GPS…"}
            if authorized && scheduled==nil && Date()>=fallbackAfter {
                let check=ride.date.addingTimeInterval(-3600)
                do {try await notifyPickup(ride,at:check,estimated:false);scheduled=check;fallback=true}
                catch {alertWarning="Pickup alert unavailable."}
            }
            guard !Task.isCancelled,key==departureKey else{return}
            presentIfReady()
            do {try await Task.sleep(for:.seconds(3))} catch {return}
        }
    }
}
