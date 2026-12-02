import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:home_medicine_flutter/data/api_auth_repository.dart';
import 'package:home_medicine_flutter/data/api_client.dart';
import 'package:home_medicine_flutter/data/api_medicine_repository.dart';
import 'package:home_medicine_flutter/data/api_workflow_repository.dart';
import 'package:home_medicine_flutter/data/app_stores.dart';
import 'package:home_medicine_flutter/features/home/production_shell.dart';
import 'package:home_medicine_flutter/features/medicine/medicine_inventory_state.dart';
import 'package:home_medicine_flutter/models/medicine_models.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

void main() {
  test('inventory status distinguishes zero, unknown, threshold and handled batches', () {
    const knownZero = MedicineRecord(
      id: 'zero',
      name: 'zero',
      batches: [BatchRecord(id: 'one', quantity: 0)],
    );
    const handledOnly = MedicineRecord(id: 'handled', name: 'handled', stockStatus: 'exhausted', batches: [
      BatchRecord(id: 'handled-batch', quantity: 0, dispositionStatus: 'handled'),
    ]);
    expect(medicineAttention(handledOnly), isNull);
    expect(medicineIsExhausted(handledOnly), isFalse);
    expect(medicineAttention(knownZero), MedicineAttention.exhausted);
    expect(medicineInventoryQuantity(knownZero), '0份');
    const partial = MedicineRecord(
      id: 'partial',
      name: 'partial',
      batches: [
        BatchRecord(id: 'one', quantity: 0, unit: 'box'),
        BatchRecord(id: 'two', quantity: null, unit: 'box'),
        BatchRecord(
          id: 'handled',
          quantity: 0,
          dispositionStatus: 'handled',
          managementExpiryState: ExpiryInfo(state: 'expired'),
        ),
      ],
    );
    expect(medicineAttention(partial), isNull);
    expect(medicineInventoryQuantity(partial), '0盒 + 未知');
    const normalWithoutThreshold = MedicineRecord(
      id: 'known',
      name: 'known',
      batches: [BatchRecord(id: 'one', quantity: 2, unit: 'box')],
    );
    expect(medicineAttention(normalWithoutThreshold), isNull);
    expect(medicineInventoryQuantity(normalWithoutThreshold), '2盒');
    const low = MedicineRecord(
      id: 'low',
      name: 'low',
      stockStatus: 'low',
      stockQuantity: 3,
      stockUnit: 'box',
      batches: [BatchRecord(id: 'low-batch', quantity: 3)],
      lowStockThreshold: StockThreshold(quantity: 3, unit: 'box'),
    );
    expect(medicineAttention(low), MedicineAttention.low);
    expect(
      medicineAttentionReason(low, MedicineAttention.low),
      contains('达到或低于'),
    );
  });

  test('an expired unhandled batch takes priority over an unknown date', () {
    const medicine = MedicineRecord(
      id: 'mixed',
      name: 'mixed',
      batches: [
        BatchRecord(id: 'unknown'),
        BatchRecord(
          id: 'expired',
          managementExpiryState: ExpiryInfo(state: 'expired'),
        ),
      ],
    );
    expect(medicineAttention(medicine), MedicineAttention.expired);
    const expiring = MedicineRecord(
      id: 'soon',
      name: 'soon',
      batches: [
        BatchRecord(
          id: 'one',
          managementExpiryState: ExpiryInfo(state: 'due_this_month'),
        ),
      ],
    );
    expect(medicineAttention(expiring), MedicineAttention.expiring);
  });

  test(
    'legacy expiry values keep their precision and reject invalid dates',
    () {
      const month = BatchRecord(
        id: 'month',
        expiryValue: '2027-04',
        expiryPrecision: 'month',
        managementExpiryDate: '2027-04-30',
        managementExpirySource: 'package',
      );
      expect(batchInventoryExpiry(month)?.label, '2027-04（包装按月）');
      const day = BatchRecord(
        id: 'day',
        expiryValue: '2027-04-21',
        expiryPrecision: 'day',
        managementExpiryDate: '2027-04-21',
      );
      expect(batchInventoryExpiry(day)?.label, '2027-04-21');
      const opened = BatchRecord(
        id: 'opened',
        expiryValue: '2027-04',
        expiryPrecision: 'month',
        managementExpiryDate: '2027-04-05',
        managementExpirySource: 'opened',
      );
      expect(batchInventoryExpiry(opened)?.label, '2027-04-05');
      const invalid = BatchRecord(
        id: 'invalid',
        expiryValue: '2027-02-30',
        expiryPrecision: 'day',
      );
      expect(batchInventoryExpiry(invalid), isNull);
      const unknownManagement = BatchRecord(
        id: 'unknown',
        expiryValue: '2027-04',
        expiryPrecision: 'month',
      );
      expect(batchInventoryExpiry(unknownManagement), isNull);
      const archived = MedicineRecord(
        id: 'archived',
        name: 'archived',
        isArchived: true,
        stockStatus: 'low',
      );
      expect(medicineAttention(archived), isNull);
    },
  );

  testWidgets('cabinet groups actionable inventory while retaining search', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(800, 1800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final store = MemoryInventoryLocalStore();
    final api = ApiClient(
      baseUrl: 'https://synthetic.invalid',
      tokenProvider: () async => 'synthetic-token',
      client: MockClient((request) async {
        if (request.url.path == '/api/v1/medicines') {
          return http.Response(
            jsonEncode({
              'medicines': [
                {
                  'id': 'normal',
                  'name': '普通库存',
                  'batches': [
                    {
                      'id': 'normal-batch',
                      'quantity': 2,
                      'unit': 'box',
                      'managementExpiryDate': '2028-02-01',
                      'managementExpiryState': {'state': 'normal'},
                    },
                  ],
                },
                {
                  'id': 'low',
                  'name': '低库存药',
                  'stockStatus': {'state': 'low'},
                  'batches': [
                    {'id': 'low-batch', 'quantity': 1, 'unit': 'box'},
                  ],
                },
                {
                  'id': 'zero',
                  'name': '零库存药',
                  'batches': [
                    {'id': 'zero-batch', 'quantity': 0, 'unit': 'box'},
                  ],
                },
              ],
            }),
            200,
            headers: {'content-type': 'application/json; charset=utf-8'},
          );
        }
        if (request.url.path == '/api/v1/families/current') {
          return http.Response(
            jsonEncode({
              'family': {'id': 'family', 'name': '家庭', 'role': 'owner'},
            }),
            200,
          );
        }
        if (request.url.path == '/api/v1/notifications/pending') {
          return http.Response(jsonEncode({'items': []}), 200);
        }
        throw StateError('Unexpected request ${request.url.path}');
      }),
    );
    addTearDown(api.close);
    await tester.pumpWidget(
      MaterialApp(
        home: CabinetHomePage(
          repository: ApiMedicineRepository(api: api, localStore: store),
          familyRepository: ApiFamilyRepository(api: api, localStore: store),
          workflow: ApiWorkflowRepository(api: api),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('需要关注'), findsOneWidget);
    expect(find.text('其他库存'), findsOneWidget);
    expect(find.text('已用完'), findsOneWidget);
    expect(find.text('库存不足'), findsOneWidget);
    expect(find.text('未设阈值'), findsOneWidget);
    expect(
      tester.getTopLeft(find.text('低库存药')).dy,
      lessThan(tester.getTopLeft(find.text('其他库存')).dy),
    );
    tester.view.physicalSize = const Size(320, 800);
    tester.platformDispatcher.textScaleFactorTestValue = 2;
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    tester.view.physicalSize = const Size(800, 1800);
    tester.platformDispatcher.textScaleFactorTestValue = 1;
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(EditableText), '普通库存');
    await tester.pumpAndSettle();
    expect(find.byWidgetPredicate((widget) => widget is Text && widget.data == '普通库存'), findsOneWidget);
    expect(find.text('低库存药'), findsNothing);
    expect(find.text('需要关注'), findsNothing);
    expect(find.text('其他库存'), findsNothing);
  });
}
