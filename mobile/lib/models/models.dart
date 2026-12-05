class ServerVersion {
  final String version;
  final String? commit;
  final String? name;

  const ServerVersion({required this.version, this.commit, this.name});

  factory ServerVersion.fromJson(Map<String, dynamic> json) => ServerVersion(
        version: (json['version'] ?? 'unknown').toString(),
        commit: json['commit']?.toString(),
        name: json['name']?.toString(),
      );
}

class MobileUser {
  final String id;
  final String username;
  final String role;
  final String avatar;

  const MobileUser({
    required this.id,
    required this.username,
    required this.role,
    required this.avatar,
  });

  factory MobileUser.fromJson(Map<String, dynamic> json) => MobileUser(
        id: (json['id'] ?? '').toString(),
        username: (json['username'] ?? '').toString(),
        role: (json['role'] ?? 'contributor').toString(),
        avatar: (json['avatar'] ?? '').toString(),
      );

  Map<String, dynamic> toJson() => {
        'id': id,
        'username': username,
        'role': role,
        'avatar': avatar,
      };
}

class AuthStatus {
  final bool authed;
  final MobileUser? user;
  final String? account;
  final bool localAuth;
  final bool emailAuth;
  final bool publicReads;

  const AuthStatus({
    required this.authed,
    this.user,
    this.account,
    required this.localAuth,
    required this.emailAuth,
    required this.publicReads,
  });

  factory AuthStatus.fromJson(Map<String, dynamic> json) => AuthStatus(
        authed: json['authed'] == true,
        user: json['user'] is Map<String, dynamic>
            ? MobileUser.fromJson(json['user'] as Map<String, dynamic>)
            : null,
        account: json['account']?.toString(),
        localAuth: json['localAuth'] != false,
        emailAuth: json['emailAuth'] != false,
        publicReads: json['publicReads'] == true,
      );
}

class LocationEnrichment {
  final bool worthShooting;
  final double? worthProbability;
  final int? photoScore;
  final String? subject;
  final String? bestLight;
  final String? suggestedName;
  final String? notes;
  final List<String> tags;
  final String? provider;
  final String? model;

  const LocationEnrichment({
    required this.worthShooting,
    this.worthProbability,
    this.photoScore,
    this.subject,
    this.bestLight,
    this.suggestedName,
    this.notes,
    this.tags = const [],
    this.provider,
    this.model,
  });

  factory LocationEnrichment.fromJson(Map<String, dynamic> json) =>
      LocationEnrichment(
        worthShooting: json['worthShooting'] != false,
        worthProbability: (json['worthProbability'] as num?)?.toDouble(),
        photoScore: (json['photoScore'] as num?)?.round(),
        subject: json['subject']?.toString(),
        bestLight: json['bestLight']?.toString(),
        suggestedName: json['suggestedName']?.toString(),
        notes: json['notes']?.toString(),
        tags: (json['tags'] as List?)?.map((e) => e.toString()).toList() ??
            const [],
        provider: json['provider']?.toString(),
        model: json['model']?.toString(),
      );
}

class Spot {
  final String id;
  final String? placeId;
  final String ownerId;
  final String name;
  final String notes;
  final double lat;
  final double lng;
  final List<String> tags;
  final double? facingDeg;
  final double? fovDeg;
  final List<String> goodPhases;
  final List<String> goodConditions;
  final String avoid;
  final String visibility;
  final int photoCount;
  final String? coverThumbUrl;
  final String? coverImageUrl;
  final LocationEnrichment? aiEnrichment;

  const Spot({
    required this.id,
    this.placeId,
    required this.ownerId,
    required this.name,
    required this.notes,
    required this.lat,
    required this.lng,
    required this.tags,
    this.facingDeg,
    this.fovDeg,
    this.goodPhases = const [],
    this.goodConditions = const [],
    this.avoid = '',
    required this.visibility,
    this.photoCount = 0,
    this.coverThumbUrl,
    this.coverImageUrl,
    this.aiEnrichment,
  });

  factory Spot.fromJson(Map<String, dynamic> json) {
    final gt = json['goodTimes'] as Map<String, dynamic>? ?? const {};
    return Spot(
      id: (json['id'] ?? '').toString(),
      placeId: json['placeId']?.toString(),
      ownerId: (json['ownerId'] ?? '').toString(),
      name: (json['name'] ?? '').toString(),
      notes: (json['notes'] ?? '').toString(),
      lat: (json['lat'] as num).toDouble(),
      lng: (json['lng'] as num).toDouble(),
      tags: (json['tags'] as List?)?.map((e) => e.toString()).toList() ??
          const [],
      facingDeg: (json['facingDeg'] as num?)?.toDouble(),
      fovDeg: (json['fovDeg'] as num?)?.toDouble(),
      goodPhases:
          (gt['phases'] as List?)?.map((e) => e.toString()).toList() ??
              const [],
      goodConditions:
          (gt['conditions'] as List?)?.map((e) => e.toString()).toList() ??
              const [],
      avoid: (gt['avoid'] ?? '').toString(),
      visibility: (json['visibility'] ?? 'private').toString(),
      photoCount: (json['photoCount'] as num?)?.round() ?? 0,
      coverThumbUrl: json['coverThumbUrl']?.toString(),
      coverImageUrl: json['coverImageUrl']?.toString(),
      aiEnrichment: json['aiEnrichment'] is Map<String, dynamic>
          ? LocationEnrichment.fromJson(
              json['aiEnrichment'] as Map<String, dynamic>)
          : null,
    );
  }
}

class Place {
  final String id;
  final String ownerId;
  final String name;
  final String notes;
  final String access;
  final double lat;
  final double lng;
  final String visibility;

  const Place({
    required this.id,
    required this.ownerId,
    required this.name,
    required this.notes,
    required this.access,
    required this.lat,
    required this.lng,
    required this.visibility,
  });

  factory Place.fromJson(Map<String, dynamic> json) => Place(
        id: (json['id'] ?? '').toString(),
        ownerId: (json['ownerId'] ?? '').toString(),
        name: (json['name'] ?? '').toString(),
        notes: (json['notes'] ?? '').toString(),
        access: (json['access'] ?? '').toString(),
        lat: (json['lat'] as num).toDouble(),
        lng: (json['lng'] as num).toDouble(),
        visibility: (json['visibility'] ?? 'private').toString(),
      );
}

class Candidate {
  final String id;
  final String source;
  final String ref;
  final String name;
  final double lat;
  final double lng;
  final Map<String, dynamic> tags;
  final LocationEnrichment? aiEnrichment;

  const Candidate({
    required this.id,
    required this.source,
    required this.ref,
    required this.name,
    required this.lat,
    required this.lng,
    this.tags = const {},
    this.aiEnrichment,
  });

  factory Candidate.fromJson(Map<String, dynamic> json) => Candidate(
        id: (json['id'] ?? '').toString(),
        source: (json['source'] ?? 'osm').toString(),
        ref: (json['ref'] ?? '').toString(),
        name: (json['name'] ?? '').toString(),
        lat: (json['lat'] as num).toDouble(),
        lng: (json['lng'] as num).toDouble(),
        tags: json['tags'] is Map<String, dynamic>
            ? json['tags'] as Map<String, dynamic>
            : const {},
        aiEnrichment: json['aiEnrichment'] is Map<String, dynamic>
            ? LocationEnrichment.fromJson(
                json['aiEnrichment'] as Map<String, dynamic>)
            : null,
      );
}

class SpotPhoto {
  final String id;
  final String url;
  final String thumbUrl;
  final String caption;
  final double? focalLength;
  final String? dateTimeOriginal;

  const SpotPhoto({
    required this.id,
    required this.url,
    required this.thumbUrl,
    required this.caption,
    this.focalLength,
    this.dateTimeOriginal,
  });

  factory SpotPhoto.fromJson(Map<String, dynamic> json) => SpotPhoto(
        id: (json['id'] ?? '').toString(),
        url: (json['url'] ?? '').toString(),
        thumbUrl: (json['thumbUrl'] ?? '').toString(),
        caption: (json['caption'] ?? '').toString(),
        focalLength: (json['focalLength'] as num?)?.toDouble(),
        dateTimeOriginal: json['dateTimeOriginal']?.toString(),
      );
}

/// A geotagged Wikimedia Commons photo shown as reference for a spot.
class CommonsImage {
  final String title;
  final String pageUrl;
  final String? thumbUrl;
  final double lat;
  final double lng;
  final double? focal35;
  final double? focalRaw;
  final String? takenAt;
  final String? model;

  const CommonsImage({
    required this.title,
    required this.pageUrl,
    this.thumbUrl,
    required this.lat,
    required this.lng,
    this.focal35,
    this.focalRaw,
    this.takenAt,
    this.model,
  });

  factory CommonsImage.fromJson(Map<String, dynamic> json) => CommonsImage(
        title: (json['title'] ?? '').toString(),
        pageUrl: (json['pageUrl'] ?? '').toString(),
        thumbUrl: json['thumbUrl']?.toString(),
        lat: (json['lat'] as num?)?.toDouble() ?? 0,
        lng: (json['lng'] as num?)?.toDouble() ?? 0,
        focal35: (json['focal35'] as num?)?.toDouble(),
        focalRaw: (json['focalRaw'] as num?)?.toDouble(),
        takenAt: json['takenAt']?.toString(),
        model: json['model']?.toString(),
      );
}

class EventRsvpSummary {
  final int going;
  final int interested;
  final String? mine;

  const EventRsvpSummary({
    this.going = 0,
    this.interested = 0,
    this.mine,
  });

  factory EventRsvpSummary.fromJson(Map<String, dynamic>? json) =>
      EventRsvpSummary(
        going: (json?['going'] as num?)?.round() ?? 0,
        interested: (json?['interested'] as num?)?.round() ?? 0,
        mine: json?['mine']?.toString(),
      );
}

class EventItem {
  final String group;
  final String title;
  final String description;
  final String startTime;
  final String? endTime;
  final String venueName;
  final String address;
  final String locality;
  final double? lat;
  final double? lng;
  final String imageUrl;
  final String category;
  final List<String> vehicles;
  final List<String> disciplines;
  final String priceText;
  final bool isOnline;
  final bool dateOnly;
  final double photoScore;
  final String url;
  final bool starred;
  final bool hidden;
  final EventRsvpSummary rsvp;

  const EventItem({
    required this.group,
    required this.title,
    required this.description,
    required this.startTime,
    this.endTime,
    required this.venueName,
    required this.address,
    required this.locality,
    this.lat,
    this.lng,
    required this.imageUrl,
    required this.category,
    this.vehicles = const [],
    this.disciplines = const [],
    required this.priceText,
    required this.isOnline,
    required this.dateOnly,
    required this.photoScore,
    required this.url,
    required this.starred,
    required this.hidden,
    this.rsvp = const EventRsvpSummary(),
  });

  factory EventItem.fromJson(Map<String, dynamic> json) => EventItem(
        group: (json['group'] ?? '').toString(),
        title: (json['title'] ?? '').toString(),
        description: (json['description'] ?? '').toString(),
        startTime: (json['startTime'] ?? '').toString(),
        endTime: json['endTime']?.toString(),
        venueName: (json['venueName'] ?? '').toString(),
        address: (json['address'] ?? '').toString(),
        locality: (json['locality'] ?? '').toString(),
        lat: (json['lat'] as num?)?.toDouble(),
        lng: (json['lng'] as num?)?.toDouble(),
        imageUrl: (json['imageUrl'] ?? '').toString(),
        category: (json['category'] ?? '').toString(),
        vehicles: (json['vehicles'] as List?)?.map((e) => e.toString()).toList() ??
            const [],
        disciplines:
            (json['disciplines'] as List?)?.map((e) => e.toString()).toList() ??
                const [],
        priceText: (json['priceText'] ?? '').toString(),
        isOnline: json['isOnline'] == true,
        dateOnly: json['dateOnly'] == true,
        photoScore: (json['photoScore'] as num?)?.toDouble() ?? 0,
        url: (json['url'] ?? '').toString(),
        starred: json['starred'] == true,
        hidden: json['hidden'] == true,
        rsvp: EventRsvpSummary.fromJson(
            json['rsvp'] as Map<String, dynamic>?),
      );

  EventItem copyWith({bool? starred, bool? hidden, EventRsvpSummary? rsvp}) =>
      EventItem(
        group: group,
        title: title,
        description: description,
        startTime: startTime,
        endTime: endTime,
        venueName: venueName,
        address: address,
        locality: locality,
        lat: lat,
        lng: lng,
        imageUrl: imageUrl,
        category: category,
        vehicles: vehicles,
        disciplines: disciplines,
        priceText: priceText,
        isOnline: isOnline,
        dateOnly: dateOnly,
        photoScore: photoScore,
        url: url,
        starred: starred ?? this.starred,
        hidden: hidden ?? this.hidden,
        rsvp: rsvp ?? this.rsvp,
      );
}

class CelestialPosition {
  final double azimuthDeg;
  final double altitudeDeg;

  const CelestialPosition(
      {required this.azimuthDeg, required this.altitudeDeg});

  factory CelestialPosition.fromJson(Map<String, dynamic> json) =>
      CelestialPosition(
        azimuthDeg: (json['azimuthDeg'] as num?)?.toDouble() ?? 0,
        altitudeDeg: (json['altitudeDeg'] as num?)?.toDouble() ?? 0,
      );
}

class SunEventTime {
  final String time;
  final double azimuthDeg;

  const SunEventTime({required this.time, required this.azimuthDeg});

  factory SunEventTime.fromJson(Map<String, dynamic> json) => SunEventTime(
        time: (json['time'] ?? '').toString(),
        azimuthDeg: (json['azimuthDeg'] as num?)?.toDouble() ?? 0,
      );
}

class LightBand {
  final String phase;
  final String label;
  final String start;
  final String end;

  const LightBand({
    required this.phase,
    required this.label,
    required this.start,
    required this.end,
  });

  factory LightBand.fromJson(Map<String, dynamic> json) => LightBand(
        phase: (json['phase'] ?? '').toString(),
        label: (json['label'] ?? '').toString(),
        start: (json['start'] ?? '').toString(),
        end: (json['end'] ?? '').toString(),
      );
}

class LightSummary {
  final double lat;
  final double lng;
  final String date;
  final String phase;
  final String phaseLabel;
  final CelestialPosition sun;
  final CelestialPosition moon;
  final String moonPhaseName;
  final double moonFraction;
  final SunEventTime? sunrise;
  final SunEventTime? sunset;
  final List<LightBand> dayPhases;

  const LightSummary({
    required this.lat,
    required this.lng,
    required this.date,
    required this.phase,
    required this.phaseLabel,
    required this.sun,
    required this.moon,
    required this.moonPhaseName,
    required this.moonFraction,
    this.sunrise,
    this.sunset,
    this.dayPhases = const [],
  });

  factory LightSummary.fromJson(Map<String, dynamic> json) {
    final mp = json['moonPhase'] as Map<String, dynamic>? ?? const {};
    final sr = json['sunriseSunset'] as Map<String, dynamic>? ?? const {};
    return LightSummary(
      lat: (json['lat'] as num?)?.toDouble() ?? 0,
      lng: (json['lng'] as num?)?.toDouble() ?? 0,
      date: (json['date'] ?? '').toString(),
      phase: (json['phase'] ?? '').toString(),
      phaseLabel: (json['phaseLabel'] ?? '').toString(),
      sun: CelestialPosition.fromJson(
          json['sun'] as Map<String, dynamic>? ?? const {}),
      moon: CelestialPosition.fromJson(
          json['moon'] as Map<String, dynamic>? ?? const {}),
      moonPhaseName: (mp['name'] ?? '').toString(),
      moonFraction: (mp['fraction'] as num?)?.toDouble() ?? 0,
      sunrise: sr['sunrise'] is Map<String, dynamic>
          ? SunEventTime.fromJson(sr['sunrise'] as Map<String, dynamic>)
          : null,
      sunset: sr['sunset'] is Map<String, dynamic>
          ? SunEventTime.fromJson(sr['sunset'] as Map<String, dynamic>)
          : null,
      dayPhases: (json['dayPhases'] as List?)
              ?.whereType<Map<String, dynamic>>()
              .map(LightBand.fromJson)
              .toList() ??
          const [],
    );
  }
}

class AlignmentWindow {
  final String body;
  final String start;
  final String end;
  final double azimuthDeg;
  final double altitudeDeg;

  const AlignmentWindow({
    required this.body,
    required this.start,
    required this.end,
    required this.azimuthDeg,
    required this.altitudeDeg,
  });

  factory AlignmentWindow.fromJson(Map<String, dynamic> json) =>
      AlignmentWindow(
        body: (json['body'] ?? 'sun').toString(),
        start: (json['start'] ?? '').toString(),
        end: (json['end'] ?? '').toString(),
        azimuthDeg: (json['azimuthDeg'] as num?)?.toDouble() ?? 0,
        altitudeDeg: (json['altitudeDeg'] as num?)?.toDouble() ?? 0,
      );
}

class SpotLightSummary {
  final LightSummary summary;
  final bool goodNow;
  final double? facingDeg;
  final List<AlignmentWindow> alignments;

  const SpotLightSummary({
    required this.summary,
    required this.goodNow,
    this.facingDeg,
    this.alignments = const [],
  });

  factory SpotLightSummary.fromJson(Map<String, dynamic> json) =>
      SpotLightSummary(
        summary: LightSummary.fromJson(json),
        goodNow: json['goodNow'] == true,
        facingDeg: (json['facingDeg'] as num?)?.toDouble(),
        alignments: (json['alignments'] as List?)
                ?.whereType<Map<String, dynamic>>()
                .map(AlignmentWindow.fromJson)
                .toList() ??
            const [],
      );
}

class ShootPlanWindow {
  final String start;
  final String end;
  final String phase;
  final String phaseLabel;
  final int score;
  final List<String> reasons;
  final bool goodTimeMatch;

  const ShootPlanWindow({
    required this.start,
    required this.end,
    required this.phase,
    required this.phaseLabel,
    required this.score,
    this.reasons = const [],
    this.goodTimeMatch = false,
  });

  factory ShootPlanWindow.fromJson(Map<String, dynamic> json) =>
      ShootPlanWindow(
        start: (json['start'] ?? '').toString(),
        end: (json['end'] ?? '').toString(),
        phase: (json['phase'] ?? '').toString(),
        phaseLabel: (json['phaseLabel'] ?? '').toString(),
        score: (json['score'] as num?)?.round() ?? 0,
        reasons:
            (json['reasons'] as List?)?.map((e) => e.toString()).toList() ??
                const [],
        goodTimeMatch: json['goodTimeMatch'] == true,
      );
}

class SpotShootPlan {
  final String spotId;
  final int days;
  final bool goodNow;
  final bool weatherIncluded;
  final List<ShootPlanWindow> windows;

  const SpotShootPlan({
    required this.spotId,
    required this.days,
    required this.goodNow,
    required this.weatherIncluded,
    this.windows = const [],
  });

  factory SpotShootPlan.fromJson(Map<String, dynamic> json) => SpotShootPlan(
        spotId: (json['spotId'] ?? '').toString(),
        days: (json['days'] as num?)?.round() ?? 7,
        goodNow: json['goodNow'] == true,
        weatherIncluded: json['weatherIncluded'] == true,
        windows: (json['windows'] as List?)
                ?.whereType<Map<String, dynamic>>()
                .map(ShootPlanWindow.fromJson)
                .toList() ??
            const [],
      );
}

class SunBearingHit {
  final String date;
  final String time;
  final double azimuthDeg;
  final double altitudeDeg;
  final double absoluteErrorDeg;
  final String phase;

  const SunBearingHit({
    required this.date,
    required this.time,
    required this.azimuthDeg,
    required this.altitudeDeg,
    required this.absoluteErrorDeg,
    required this.phase,
  });

  factory SunBearingHit.fromJson(Map<String, dynamic> json) => SunBearingHit(
        date: (json['date'] ?? '').toString(),
        time: (json['time'] ?? '').toString(),
        azimuthDeg: (json['azimuthDeg'] as num?)?.toDouble() ?? 0,
        altitudeDeg: (json['altitudeDeg'] as num?)?.toDouble() ?? 0,
        absoluteErrorDeg: (json['absoluteErrorDeg'] as num?)?.toDouble() ?? 0,
        phase: (json['phase'] ?? '').toString(),
      );
}

class BearingPlanResponse {
  final double bearingDeg;
  final String phase;
  final List<SunBearingHit> hits;

  const BearingPlanResponse({
    required this.bearingDeg,
    required this.phase,
    this.hits = const [],
  });

  factory BearingPlanResponse.fromJson(Map<String, dynamic> json) =>
      BearingPlanResponse(
        bearingDeg: (json['bearingDeg'] as num?)?.toDouble() ?? 0,
        phase: (json['phase'] ?? 'both').toString(),
        hits: (json['hits'] as List?)
                ?.whereType<Map<String, dynamic>>()
                .map(SunBearingHit.fromJson)
                .toList() ??
            const [],
      );
}

class FireAlert {
  final String id;
  final String title;
  final String status;
  final double lat;
  final double lng;

  const FireAlert({
    required this.id,
    required this.title,
    required this.status,
    required this.lat,
    required this.lng,
  });
}
