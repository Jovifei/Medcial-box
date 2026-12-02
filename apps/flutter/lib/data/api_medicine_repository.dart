import 'package:flutter/foundation.dart';

import '../models/medicine_models.dart';
import 'api_client.dart';
import 'app_stores.dart';

class ApiMedicineRepository extends ChangeNotifier {
  ApiMedicineRepository({required this.api, required this.localStore});

  final ApiClient api;
  final LocalAppStore localStore;
  bool isOffline = false;
  bool hasPendingWrites = false;
  DateTime? lastSyncedAt;
  List<MedicineRecord> _medicines = const [];
  List<MedicineRecord> get medicines => List.unmodifiable(_medicines);

  /// 会话代次（R10）：退出 / 换账号 / 换家庭时自增。
  /// 在途请求在回填内存或本机缓存前比对代次；不一致说明结果属于上一个会话，
  /// 必须丢弃，绝不把旧家庭的库存写回新会话（"清空后旧请求仍回灌"）。
  int _session = 0;
  // 同一会话多次刷新也要拒绝先发后到的旧列表。
  int _listRequestSeq = 0;

  bool _isCurrentSession(int captured) => captured == _session;

  /// 会话切换（退出 / 换账号 / 换家庭）时必须调用：
  /// 长期共享的 repository 内存快照若不清空，新会话会看到上一个家庭的库存（A03）。
  void clearSessionSnapshot() {
    // 先自增代次，让此刻仍在途的请求回填时自动作废（R10）。
    _session += 1;
    _listRequestSeq += 1;
    _medicines = const [];
    isOffline = false;
    hasPendingWrites = false;
    lastSyncedAt = null;
    notifyListeners();
  }

  void _requireIntent(bool Function()? isCurrent) {
    if (isCurrent != null && !isCurrent()) {
      throw const ApiException(
        statusCode: 401,
        code: 'STALE_SESSION',
        message: '会话已变更，请重新加载。',
      );
    }
  }

  Future<List<MedicineRecord>> listMedicines({
    bool includeArchived = false,
    bool Function()? isCurrent,
  }) async {
    _requireIntent(isCurrent);
    final session = _session;
    final requestSeq = ++_listRequestSeq;
    bool isLatest() => _isCurrentSession(session) && requestSeq == _listRequestSeq;
    try {
      final json = await api.get(
        '/api/v1/medicines${includeArchived ? '?includeArchived=true' : ''}',
        isCurrent: isCurrent,
        responseIsCurrent: isCurrent,
      ) as Map<String, dynamic>;
      _requireIntent(isCurrent);
      final result = (json['medicines'] as List<dynamic>? ?? [])
          .whereType<Map<String, dynamic>>()
          .map(MedicineRecord.fromJson)
          .toList(growable: false);
      // 请求在途时会话已切换：丢弃这份属于旧会话的结果，不回填内存/缓存（R10）。
      if (!isLatest()) return medicines;
      _medicines = result;
      isOffline = false;
      final syncedAt = DateTime.now();
      lastSyncedAt = syncedAt;
      _requireIntent(isCurrent);
      await localStore.saveInventory(result);
      _requireIntent(isCurrent);
      if (!isLatest()) return medicines;
      await localStore.saveLastSyncedAt(syncedAt);
      _requireIntent(isCurrent);
      if (!isLatest()) return medicines;
      notifyListeners();
      return result;
    } on ApiNetworkException {
      _requireIntent(isCurrent);
      if (!isLatest()) return medicines;
      final cached = await localStore.readInventory();
      _requireIntent(isCurrent);
      if (cached == null) rethrow;
      if (!isLatest()) return medicines;
      _medicines = cached;
      isOffline = true;
      final syncedAt = await localStore.readLastSyncedAt();
      _requireIntent(isCurrent);
      if (!isLatest()) return medicines;
      lastSyncedAt = syncedAt;
      notifyListeners();
      return cached;
    }
  }

  Future<MedicineRecord> getMedicine(
    String id, {
    bool Function()? isCurrent,
  }) async {
    _requireIntent(isCurrent);
    final session = _session;
    try {
      final json = await api.get(
        '/api/v1/medicines/$id',
        isCurrent: isCurrent,
        responseIsCurrent: isCurrent,
      );
      _requireIntent(isCurrent);
      final medicine = MedicineRecord.fromJson(json as Map<String, dynamic>);
      await _upsertMedicine(medicine, session: session, isCurrent: isCurrent);
      return medicine;
    } on ApiNetworkException {
      _requireIntent(isCurrent);
      final cached = _findCached(id);
      if (cached == null) rethrow;
      if (!_isCurrentSession(session)) return cached;
      isOffline = true;
      final syncedAt = lastSyncedAt ?? await localStore.readLastSyncedAt();
      _requireIntent(isCurrent);
      lastSyncedAt = syncedAt;
      return cached;
    }
  }

  Future<MedicineRecord> createMedicine(
    Map<String, Object?> payload, {
    bool Function()? isCurrent,
  }) async {
    _requireIntent(isCurrent);
    final session = _session;
    final json = await api.post(
      '/api/v1/medicines',
      body: payload['tagSource'] == 'user'
          ? {...payload, 'tagSource': 'manual'}
          : payload,
      isCurrent: isCurrent,
      responseIsCurrent: isCurrent,
    ) as Map<String, dynamic>;
    _requireIntent(isCurrent);
    final medicine = MedicineRecord.fromJson(json);
    await _upsertMedicine(
      medicine,
      prepend: true,
      session: session,
      isCurrent: isCurrent,
    );
    return medicine;
  }

  Future<MedicineRecord> updateMedicine(
    MedicineRecord medicine, {
    bool Function()? isCurrent,
  }) async {
    _requireIntent(isCurrent);
    final session = _session;
    final payload = <String, Object?>{
      'name': medicine.name,
      'specification': medicine.specification,
      'brand': medicine.brand,
      'manufacturer': medicine.manufacturer,
      'approvalNumber': medicine.approvalNumber,
      // B01：条码与标签必须在完整更新中回传，否则会清空小程序录入的字段。
      'barcodeValue': medicine.barcodeValue,
      'activeIngredients': medicine.activeIngredients,
      'purposeCategory': medicine.purposeCategory,
      'populationTags': medicine.populationTags,
      'purposeTags': medicine.purposeTags,
      'tagSource': medicine.tagSource == 'user' ? 'manual' : medicine.tagSource,
      'leaflet': medicine.leaflet.toJson(),
      'lowStockThreshold': medicine.lowStockThreshold?.toJson(),
      'version': medicine.version,
      'batches': medicine.batches.map(_batchUpdatePayload).toList(),
    };
    final json = await api.put(
      '/api/v1/medicines/${medicine.id}',
      payload,
      isCurrent: isCurrent,
      responseIsCurrent: isCurrent,
    ) as Map<String, dynamic>;
    _requireIntent(isCurrent);
    final updated = MedicineRecord.fromJson(json);
    await _upsertMedicine(updated, session: session, isCurrent: isCurrent);
    return updated;
  }

  Future<BatchRecord> createBatch(
    String medicineId,
    Map<String, Object?> payload,
  ) async {
    final session = _session;
    final json = await api.post(
      '/api/v1/medicines/$medicineId/batches',
      body: payload,
    ) as Map<String, dynamic>;
    final batch = BatchRecord.fromJson(json);
    final existing = _findCached(medicineId);
    if (existing != null) {
      await _upsertMedicine(
        existing.copyWith(
          batches: [...existing.batches, batch],
          version: existing.version + 1,
        ),
        session: session,
      );
    }
    return batch;
  }

  Future<BatchRecord> updateBatch(String medicineId, BatchRecord batch) async {
    final session = _session;
    final json = await api.put(
      '/api/v1/medicines/$medicineId/batches/${batch.id}',
      _batchUpdatePayload(batch),
    ) as Map<String, dynamic>;
    final updated = BatchRecord.fromJson(json);
    final medicine = _findCached(medicineId);
    if (medicine != null) {
      await _upsertMedicine(
        medicine.copyWith(
          batches: medicine.batches
              .map((current) => current.id == batch.id ? updated : current)
              .toList(growable: false),
          version: medicine.version + 1,
        ),
        session: session,
      );
    }
    return updated;
  }

  Future<MedicineRecord> splitAndOpenBatch({
    required MedicineRecord medicine,
    required BatchRecord batch,
    required double openedQuantity,
    required String openedAt,
    AfterOpeningLimit? afterOpeningLimit,
  }) async {
    final session = _session;
    if (batch.openedState != 'unopened') {
      throw const ApiException(
        statusCode: 409,
        code: 'BATCH_OPENING_STATE_UNKNOWN',
        message: '只有已确认未开封的批次可以拆分；状态未记录时请先核实，或按整批记录开封。',
      );
    }
    if (batch.quantity == null ||
        openedQuantity <= 0 ||
        batch.quantity! <= openedQuantity) {
      throw const ApiException(
        statusCode: 400,
        code: 'INVALID_SPLIT_QUANTITY',
        message: '拆分数量必须小于该批次的已知剩余数量。',
      );
    }
    if (!medicine.batches.any((current) => current.id == batch.id)) {
      throw const ApiException(
        statusCode: 404,
        code: 'BATCH_NOT_FOUND',
        message: '当前药品中找不到要开封的库存批次，请刷新后重试。',
      );
    }
    final json = await api.post(
      '/api/v1/medicines/${medicine.id}/batches/${batch.id}/open-split',
      body: {
        'version': batch.version,
        'openedQuantity': openedQuantity,
        'openedAt': openedAt,
        if (afterOpeningLimit != null)
          'afterOpeningLimit': afterOpeningLimit.toJson(),
        'confirmed': true,
      },
    ) as Map<String, dynamic>;
    final openedBatch = BatchRecord.fromJson(
      json['openedBatch'] as Map<String, dynamic>,
    );
    final remainingBatch = BatchRecord.fromJson(
      json['remainingBatch'] as Map<String, dynamic>,
    );
    final batches = <BatchRecord>[];
    for (final current in medicine.batches) {
      if (current.id == batch.id) {
        batches
          ..add(remainingBatch)
          ..add(openedBatch);
      } else {
        batches.add(current);
      }
    }
    final updated = medicine.copyWith(
      batches: batches,
      version: medicine.version + 1,
    );
    await _upsertMedicine(updated, session: session);
    return updated;
  }

  Future<void> deleteBatch(String medicineId, String batchId) async {
    final session = _session;
    await api.delete('/api/v1/medicines/$medicineId/batches/$batchId');
    final medicine = _findCached(medicineId);
    if (medicine != null) {
      await _upsertMedicine(
        medicine.copyWith(
          batches: medicine.batches
              .where((batch) => batch.id != batchId)
              .toList(),
          version: medicine.version + 1,
        ),
        session: session,
      );
    }
  }

  Future<void> archiveMedicine(String id) async {
    final session = _session;
    await api.delete('/api/v1/medicines/$id');
    if (!_isCurrentSession(session)) return;
    _medicines = _medicines.where((medicine) => medicine.id != id).toList();
    await _persistCache(session: session);
    notifyListeners();
  }

  Future<void> deleteMedicine(String id) async {
    final session = _session;
    await api.post('/api/v1/medicines/$id/trash');
    if (!_isCurrentSession(session)) return;
    _medicines = _medicines.where((medicine) => medicine.id != id).toList();
    await _persistCache(session: session);
    notifyListeners();
  }

  Future<DosageNoteRecord> createDosageNote(
    String medicineId, {
    required String content,
    String visibility = 'private',
  }) async {
    final session = _session;
    final json = await api.post(
      '/api/v1/medicines/$medicineId/dosage-notes',
      body: {'content': content, 'visibility': visibility},
    ) as Map<String, dynamic>;
    final note = DosageNoteRecord.fromJson(json);
    final medicine = _findCached(medicineId);
    if (medicine != null && _isCurrentSession(session)) {
      _medicines = _medicines
          .map(
            (item) => item.id == medicineId
                ? item.copyWith(dosageNotes: [...item.dosageNotes, note])
                : item,
          )
          .toList(growable: false);
      // Private dosage notes are intentionally excluded from the plain local cache.
      await _persistCache(session: session);
      notifyListeners();
    }
    return note;
  }

  Future<DosageNoteRecord> updateDosageNote(
    String medicineId,
    DosageNoteRecord note, {
    required String content,
  }) async {
    final session = _session;
    final json = await api.put(
      '/api/v1/medicines/$medicineId/dosage-notes/${note.id}',
      {
        'content': content,
        'visibility': note.visibility,
        'version': note.version,
      },
    ) as Map<String, dynamic>;
    final updated = DosageNoteRecord.fromJson(json);
    final medicine = _findCached(medicineId);
    if (medicine != null && _isCurrentSession(session)) {
      _medicines = _medicines
          .map(
            (item) => item.id == medicineId
                ? item.copyWith(
                    dosageNotes: item.dosageNotes
                        .map(
                          (current) =>
                              current.id == note.id ? updated : current,
                        )
                        .toList(growable: false),
                  )
                : item,
          )
          .toList(growable: false);
      await _persistCache(session: session);
      notifyListeners();
    }
    return updated;
  }

  Future<List<DosageNoteRecord>> listDosageNotes(String medicineId) async {
    final session = _session;
    final json = await api.get(
      '/api/v1/medicines/$medicineId/dosage-notes',
    ) as Map<String, dynamic>;
    final notes = (json['notes'] as List<dynamic>? ?? [])
        .whereType<Map<String, dynamic>>()
        .map(DosageNoteRecord.fromJson)
        .toList(growable: false);
    final medicine = _findCached(medicineId);
    if (medicine != null && _isCurrentSession(session)) {
      _medicines = _medicines
          .map(
            (item) => item.id == medicineId
                ? item.copyWith(dosageNotes: notes)
                : item,
          )
          .toList(growable: false);
      notifyListeners();
    }
    return notes;
  }

  Future<void> _persistCache({int? session, bool Function()? isCurrent}) {
    _requireIntent(isCurrent);
    // 会话已切换时不写缓存，避免旧会话数据落到本机（R10）。
    if (session != null && !_isCurrentSession(session)) return Future.value();
    return localStore.saveInventory(_medicines);
  }

  Future<void> _upsertMedicine(
    MedicineRecord medicine, {
    bool prepend = false,
    int? session,
    bool Function()? isCurrent,
  }) async {
    _requireIntent(isCurrent);
    if (session != null && !_isCurrentSession(session)) return;
    final existingIndex = _medicines.indexWhere(
      (item) => item.id == medicine.id,
    );
    if (existingIndex >= 0) {
      final copy = List<MedicineRecord>.of(_medicines);
      copy[existingIndex] = medicine;
      _medicines = copy;
    } else if (prepend) {
      _medicines = [medicine, ..._medicines];
    } else {
      _medicines = [..._medicines, medicine];
    }
    await _persistCache(session: session, isCurrent: isCurrent);
    _requireIntent(isCurrent);
    if (session != null && !_isCurrentSession(session)) return;
    isOffline = false;
    notifyListeners();
  }

  MedicineRecord? _findCached(String id) {
    for (final medicine in _medicines) {
      if (medicine.id == id) return medicine;
    }
    return null;
  }

  Map<String, Object?> _batchUpdatePayload(BatchRecord batch) => {
    'id': batch.id.isEmpty ? null : batch.id,
    'lotNumber': batch.lotNumber,
    'expiry': {'value': batch.expiryValue, 'precision': batch.expiryPrecision},
    'quantity': batch.quantity,
    'unit': batch.unit,
    'confirmedUnitsPerPackage': batch.confirmedUnitsPerPackage,
    'conversionUnit': batch.conversionUnit,
    'storageLocation': batch.storageLocation,
    'openedState': batch.openedState,
    'openedAt': batch.openedAt,
    'afterOpeningLimit': batch.afterOpeningLimit?.toJson(),
    'version': batch.version,
  };
}
