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
    func pickupPoint(_ trip:Pickup) async throws -> CLLocationCoordinate2D {
        if departureID==trip.id,let target=approachTarget {return target}
        let query=MKLocalSearch.Request()
        query.naturalLanguageQuery=trip.from
        query.resultTypes=[.address,.pointOfInterest]
        if let response=try? await MKLocalSearch(request:query).start(),
           response.mapItems.count==1,let point=response.mapItems.first?.placemark.coordinate,
           CLLocationCoordinate2DIsValid(point) {return point}
        try Task.checkCancellation()
        let line=try await dispatchRequest("rideRoute",["trip":trip.id],as:RideLine.self)
        guard let point=line.legs.first?.first else {throw URLError(.badServerResponse)}
        return point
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
        content.body="Pickup at "+ride.date.formatted(date:.omitted,time:.shortened)+". "+(estimated ? "Tap for directions to pickup." : "Open ZYPKC to check drive time.")
        content.sound = .default
        content.userInfo=["pickup":ride.id]
        let trigger=UNTimeIntervalNotificationTrigger(timeInterval:max(1,date.timeIntervalSinceNow),repeats:false)
        try await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier:"nextPickup",content:content,trigger:trigger))
    }
    func watchDeparture() async {
        guard connected,tripsLoaded else{return}
        let key=departureKey
        clearPickupAlert()
        approachRoute=nil
        approachTarget=nil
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
        gps.desiredAccuracy=kCLLocationAccuracyNearestTenMeters
        gps.pausesLocationUpdatesAutomatically=false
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
            else if let fix=gps.location,fix.horizontalAccuracy>=0,fix.horizontalAccuracy<=80,abs(fix.timestamp.timeIntervalSinceNow)<45 {
                let moved=(lastFix?.distance(from:fix) ?? 0)>400
                if Date()>=refresh || (moved && Date().timeIntervalSince(lastFix?.timestamp ?? .distantPast)>30) {
                    refresh=Date().addingTimeInterval(30)
                    lastFix=fix
                    do {
                        if target==nil {
                            target=try await pickupPoint(ride)
                            guard !Task.isCancelled,key==departureKey else{return}
                            approachTarget=target
                        }
                        guard let target else{throw URLError(.badServerResponse)}
                        let request=MKDirections.Request()
                        request.source=MKMapItem(placemark:MKPlacemark(coordinate:fix.coordinate))
                        request.destination=MKMapItem(placemark:MKPlacemark(coordinate:target))
                        request.transportType = .automobile
                        request.departureDate=Date()
                        let duration:Double
                        var approach:MKRoute?
                        if fix.distance(from:CLLocation(latitude:target.latitude,longitude:target.longitude))<40 {
                            duration=0
                        } else {
                            guard let route=try await MKDirections(request:request).calculate().routes.first,route.expectedTravelTime>0 else {throw URLError(.badServerResponse)}
                            approach=route
                            duration=route.expectedTravelTime
                        }
                        guard !Task.isCancelled,key==departureKey else{return}
                        approachRoute=approach
                        let minutes=Int(ceil(duration/60))
                        let leave=ride.date.addingTimeInterval(-Double(minutes+bufferMinutes)*60)
                        departureDate=leave
                        departureText=duration==0 ? "Near pickup" : "Leave by "+leave.formatted(date:.omitted,time:.shortened)+" · "+String(minutes)+" min drive"
                        refresh=Date().addingTimeInterval(leave.timeIntervalSinceNow>3600 ? 300 : (leave.timeIntervalSinceNow>900 ? 60 : 30))
                        let changed=scheduled.map{$0>Date() && abs($0.timeIntervalSince(leave))>5} ?? true
                        if authorized && (fallback || changed) {
                            try await notifyPickup(ride,at:leave,estimated:true)
                            scheduled=leave
                            fallback=false
                        }
                    } catch {
                        guard !Task.isCancelled,key==departureKey else{return}
                        departureText=departureDate==nil ? "Unable to estimate drive time. Retrying…" : "Updating pickup estimate…"
                        if authorized && scheduled==nil && departureDate != nil {alertWarning="Pickup alert unavailable."}
                    }
                }
            } else {departureText="Waiting for current GPS…";refresh = .distantPast}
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
