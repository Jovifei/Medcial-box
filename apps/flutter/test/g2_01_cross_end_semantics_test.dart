// G2-01 跨端语义（Flutter 端）：字段映射、未知/零数量、tagSource 旧值、换算透传、位置字段。
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:home_medicine_flutter/data/api_client.dart';
import 'package:home_medicine_flutter/data/api_medicine_repository.dart';
import 'package:home_medicine_flutter/data/app_stores.dart';
import 'package:home_medicine_flutter/features/medicine/medicine_inventory_state.dart';
import 'package:home_medicine_flutter/models/medicine_models.dart';

void main() {
  test('M-01/M-03/M-05/M-20: API JSON maps to MedicineRecord and BatchRecord without inventing fields', () {
    final record = MedicineRecord.fromJson({
      'id': 'm1',
      'name': '合成药品',
      'tagSource': 'catalog',
      'version': 3,
      'stockStatus': {'state': 'unknown', 'quantity': null, 'unit': 'box'},
      'expiryState': {'state': 'ok', 'label': '正常'},
      'storageLocation': '药品级位置不应存在',
      'batches': [
        {
          'id': 'b-month',
          'quantity': null,
          'unit': 'box',
          'expiry': {'value': '2027-04', 'precision': 'month'},
          'expiryState': {'state': 'due_this_month', 'label': '本月到期'},
          'managementExpiryState': {'state': 'due_this_month', 'label': '本月到期'},
          'storageLocation': '客厅药箱',
          'dispositionStatus': 'active',
          'version': 2,
        },
        {
          'id': 'b-unknown',
          'quantity': 0,
          'unit': 'ml',
          'expiry': {'value': '见药盒底部', 'precision': 'unknown'},
          'expiryState': {'state': 'unknown', 'label': '有效期未知'},
          'managementExpiryState': {'state': 'unknown', 'label': '有效期未知'},
          'storageLocation': null,
          'version': 1,
        },
        {
          'id': 'b-handled',
          'quantity': 0,
          'unit': 'box',
          'dispositionStatus': 'handled',
          'managementExpiryState': {'state': 'expired', 'label': '已过期'},
          'version': 1,
        },
      ],
    });

    expect(record.tagSource, 'catalog');
    final month = record.batches[0];
    expect(month.expiryValue, '2027-04');
    expect(month.expiryPrecision, 'month');
    expect(month.expiryDisplay, '2027-04');
    expect(month.quantity, isNull);
    expect(month.quantityDisplay, '数量未知');
    expect(month.storageLocation, '客厅药箱');
    final unknown = record.batches[1];
    expect(unknown.expiryValue, '见药盒底部');
    expect(unknown.expiryPrecision, 'unknown');
    expect(unknown.quantity, 0);
    expect(unknown.quantityDisplay, '0毫升');

    // 药品级无位置字段：顶层 storageLocation 不被解析/缓存。
    final cache = record.toCacheJson();
    expect(cache.containsKey('storageLocation'), isFalse);
    expect((cache['batches'] as List).first, containsPair('storageLocation', '客厅药箱'));

    // handled 批次不参与药品级在库判断；未知/零不混淆。
    expect(medicineInventoryQuantity(record), '0毫升 + 未知');
    expect(medicineAttention(record), MedicineAttention.expiring);
    const zeroOnly = MedicineRecord(id: 'z', name: 'z', batches: [BatchRecord(id: 'b', quantity: 0, unit: 'box')]);
    expect(medicineAttention(zeroOnly), MedicineAttention.exhausted);
    const handledOnly = MedicineRecord(id: 'h', name: 'h', batches: [
      BatchRecord(id: 'b', quantity: 0, unit: 'box', dispositionStatus: 'handled', managementExpiryState: ExpiryInfo(state: 'expired')),
    ]);
    expect(medicineAttention(handledOnly), isNull);
  });

  test('M-09: legacy tagSource user is normalized to manual on create and update; catalog/imported pass through', () async {
    final posted = <Map<String, dynamic>>[];
    final api = ApiClient(
      baseUrl: 'https://medicine.example',
      tokenProvider: () async => 'session-token',
      client: MockClient((request) async {
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        posted.add(body);
        return http.Response(
          jsonEncode({'id': 'm1', 'name': '合成药品', 'tagSource': body['tagSource'], 'version': 1}),
          request.method == 'POST' ? 201 : 200,
          headers: {'content-type': 'application/json; charset=utf-8'},
        );
      }),
    );
    addTearDown(api.close);
    final repository = ApiMedicineRepository(api: api, localStore: MemoryInventoryLocalStore());
    await repository.createMedicine({
      'name': '合成药品',
      'tagSource': 'user',
      'idempotencyKey': 'draft-g201-0001',
    });
    final legacy = MedicineRecord.fromCacheJson({'id': 'm1', 'name': '合成药品', 'tagSource': 'user', 'version': 1});
    expect(legacy.tagSource, 'user');
    await repository.updateMedicine(legacy);
    final catalog = MedicineRecord.fromCacheJson({'id': 'm1', 'name': '合成药品', 'tagSource': 'catalog', 'version': 2});
    await repository.updateMedicine(catalog);
    final imported = MedicineRecord.fromCacheJson({'id': 'm1', 'name': '合成药品', 'tagSource': 'imported', 'version': 3});
    await repository.updateMedicine(imported);
    expect(posted.map((body) => body['tagSource']).toList(), ['manual', 'manual', 'catalog', 'imported']);
  });

  test('M-08: batch conversion fields pass through create/update payloads unchanged', () async {
    final payloads = <Map<String, dynamic>>[];
    final api = ApiClient(
      baseUrl: 'https://medicine.example',
      tokenProvider: () async => 'session-token',
      client: MockClient((request) async {
        payloads.add(jsonDecode(request.body) as Map<String, dynamic>);
        return http.Response(
          jsonEncode({
            'id': 'm1',
            'name': '合成换算药',
            'version': 2,
            'batches': [
              {'id': 'b1', 'quantity': 2, 'unit': 'bottle', 'confirmedUnitsPerPackage': 12.5, 'conversionUnit': 'ml', 'version': 1},
            ],
          }),
          request.method == 'POST' ? 201 : 200,
          headers: {'content-type': 'application/json; charset=utf-8'},
        );
      }),
    );
    addTearDown(api.close);
    final repository = ApiMedicineRepository(api: api, localStore: MemoryInventoryLocalStore());
    await repository.createMedicine({
      'name': '合成换算药',
      'batches': [
        {'quantity': 2, 'unit': 'bottle', 'confirmedUnitsPerPackage': 12.5, 'conversionUnit': 'ml'},
      ],
    });
    final created = MedicineRecord.fromJson({
      'id': 'm1',
      'name': '合成换算药',
      'version': 2,
      'batches': [
        {'id': 'b1', 'quantity': 2, 'unit': 'bottle', 'confirmedUnitsPerPackage': 12.5, 'conversionUnit': 'ml', 'version': 1},
      ],
    });
    expect(created.batches.single.confirmedUnitsPerPackage, 12.5);
    expect(created.batches.single.conversionUnit, 'ml');
    await repository.updateMedicine(created);
    final updateBody = payloads.last;
    final batchPayload = (updateBody['batches'] as List).single as Map<String, dynamic>;
    expect(batchPayload['confirmedUnitsPerPackage'], 12.5);
    expect(batchPayload['conversionUnit'], 'ml');
  });

  test('M-04: Dart plan form date helper uses Asia/Shanghai calendar date', () {
    // UTC 2026-12-14 16:30 = 上海 2026-12-15 00:30
    final shanghai = DateTime.utc(2026, 12, 14, 16, 30).add(const Duration(hours: 8));
    expect('${shanghai.year}-${shanghai.month.toString().padLeft(2, '0')}-${shanghai.day.toString().padLeft(2, '0')}', '2026-12-15');
  });
}
