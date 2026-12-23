import '../../models/medicine_models.dart';

enum MedicineAttention { expired, exhausted, expiring, low }

List<BatchRecord> activeInventoryBatches(MedicineRecord medicine) => medicine
    .batches
    .where((batch) => batch.dispositionStatus != 'handled')
    .toList();

bool medicineIsExhausted(MedicineRecord medicine) {
  final batches = activeInventoryBatches(medicine);
  return batches.isNotEmpty &&
      (medicine.stockStatus == 'exhausted' ||
          batches.every((batch) => batch.quantity == 0));
}

bool isExpiringBatch(BatchRecord batch) => const {
  'due_this_month',
  'expiring_soon',
}.contains(batch.managementExpiryState.state);

bool inventoryNeedsCheck(MedicineRecord medicine) =>
    medicine.batches.isEmpty ||
    (medicine.stockStatus == 'unknown' && medicine.lowStockThreshold != null) ||
    activeInventoryBatches(medicine).any(
      (batch) =>
          batch.quantity == null ||
          batch.managementExpiryState.state == 'unknown' ||
          (batch.openedState == 'opened' && batch.openedExpiryDate == null),
    );

List<Map<String, dynamic>> inventoryChecks(
  List<MedicineRecord> medicines,
  List<Map<String, dynamic>> remote,
) {
  // Keep individual server batch actions. Add at most one missing check per medicine and type.
  final result = [...remote];
  final seen = {for (final item in remote) (item['medicineId'], item['type'])};
  for (final medicine in medicines.where((m) => !m.isArchived)) {
    final batches = activeInventoryBatches(medicine);
    void add(String type, String message) {
      if (!seen.add((medicine.id, type))) return;
      result.add({
        'type': type,
        'medicineId': medicine.id,
        'medicineName': medicine.name,
        'message': message,
      });
    }

    if (batches.any((b) => b.isExpired)) add('expired', '有已过期批次');
    if (batches.any(isExpiringBatch)) add('expiry_due', '有临期批次');
    final exhausted = medicineIsExhausted(medicine);
    if (exhausted || (batches.isNotEmpty && medicine.stockStatus == 'low')) {
      add('low_stock', exhausted ? '已用完' : '库存不足');
    }
    if (inventoryNeedsCheck(medicine)) add('needs_check', '核对余量或效期');
  }
  return result;
}

MedicineAttention? medicineAttention(MedicineRecord medicine) {
  if (medicine.isArchived) return null;
  final batches = activeInventoryBatches(medicine);
  if (batches.isEmpty) return null;
  if (batches.any((batch) => batch.isExpired)) {
    return MedicineAttention.expired;
  }
  if (medicineIsExhausted(medicine)) {
    return MedicineAttention.exhausted;
  }
  if (batches.any(isExpiringBatch)) return MedicineAttention.expiring;
  if (medicine.stockStatus == 'low') return MedicineAttention.low;
  return null;
}

String medicineAttentionLabel(MedicineAttention state) => switch (state) {
  MedicineAttention.expired => '已过期',
  MedicineAttention.exhausted => '已用完',
  MedicineAttention.expiring => '临期',
  MedicineAttention.low => '库存不足',
};

({String sortKey, String label})? batchInventoryExpiry(BatchRecord batch) {
  bool validDate(String value, String precision) {
    final expression = precision == 'month'
        ? RegExp(r'^\d{4}-\d{2}$')
        : RegExp(r'^\d{4}-\d{2}-\d{2}$');
    if (!expression.hasMatch(value)) return false;
    final parsed = DateTime.tryParse(
      precision == 'month' ? '$value-01' : value,
    );
    return parsed != null && parsed.toIso8601String().startsWith(value);
  }

  final managementDate = batch.managementExpiryDate;
  final original = batch.expiryValue;
  if (managementDate != null && validDate(managementDate, 'day')) {
    if (batch.managementExpirySource == 'package' &&
        batch.expiryPrecision == 'month' &&
        original != null &&
        validDate(original, 'month') &&
        managementDate.startsWith(original)) {
      return (sortKey: managementDate, label: '$original（包装按月）');
    }
    return (sortKey: managementDate, label: managementDate);
  }
  return null;
}

String medicineInventoryQuantity(MedicineRecord medicine) =>
    inventoryQuantity(activeInventoryBatches(medicine));

Map<String, List<BatchRecord>> inventoryLocations(MedicineRecord medicine) {
  final locations = <String, List<BatchRecord>>{};
  for (final batch in activeInventoryBatches(medicine)) {
    (locations[batch.storageLocation?.trim() ?? ''] ??= []).add(batch);
  }
  return locations;
}

String inventoryQuantity(List<BatchRecord> batches) {
  if (batches.isEmpty) return '无批次';
  final groups = <String, double>{};
  for (final batch in batches) {
    if (batch.quantity != null) {
      groups.update(
        batch.unit,
        (value) => value + batch.quantity!,
        ifAbsent: () => batch.quantity!,
      );
    }
  }
  final values = groups.entries
      .map((entry) => '${quantityText(entry.value)}${unitLabel(entry.key)}')
      .join(' + ');
  if (batches.any((batch) => batch.quantity == null)) {
    return values.isEmpty ? '数量未知' : '$values + 未知';
  }
  return values;
}

String medicineAttentionReason(
  MedicineRecord medicine,
  MedicineAttention state,
) {
  switch (state) {
    case MedicineAttention.expired:
      return '有已过期批次，请核对库存。';
    case MedicineAttention.exhausted:
      return '当前库存已用完，请及时核对。';
    case MedicineAttention.expiring:
      return '有临近管理期限的批次，请核对库存。';
    case MedicineAttention.low:
      final threshold = medicine.lowStockThreshold;
      if (threshold != null &&
          medicine.stockQuantity != null &&
          medicine.stockUnit == threshold.unit) {
        return '当前 ${quantityText(medicine.stockQuantity)}${unitLabel(threshold.unit)}，达到或低于提醒阈值 ${quantityText(threshold.quantity)}${unitLabel(threshold.unit)}。';
      }
      return '库存达到或低于提醒阈值，请核对余量。';
  }
}
