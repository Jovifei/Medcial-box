import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:home_medicine_flutter/data/api_client.dart';
import 'package:home_medicine_flutter/data/api_medicine_repository.dart';
import 'package:home_medicine_flutter/data/api_workflow_repository.dart';
import 'package:home_medicine_flutter/data/app_stores.dart';
import 'package:home_medicine_flutter/features/pending/stocktake_page.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

void main() {
  testWidgets(
    'resume only the current stocktake, keeping saved lines read-only',
    (tester) async {
      tester.view.physicalSize = const Size(430, 1200);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final submitted = <String>[];
      final api = ApiClient(
        baseUrl: 'https://example.invalid',
        tokenProvider: () async => 'synthetic',
        client: MockClient((request) async {
          final body = switch (request.url.path) {
            '/api/v1/medicines' => {
              'medicines': [
                {
                  'id': 'medicine',
                  'name': '合成药品',
                  'batches': [
                    for (final place in ['收纳盒', '客厅', '新增位置'])
                      {
                        'id': place,
                        'version': 2,
                        'quantity': 6,
                        'unit': 'box',
                        'storageLocation': place,
                      },
                  ],
                },
              ],
            },
            '/api/v1/families/stocktakes/current' => {
              'stocktake': {
                'id': 'session',
                'status': 'open',
                'items': [
                  {
                    'batchId': '收纳盒',
                    'medicineId': 'medicine',
                    'version': 2,
                    'quantity': 6,
                    'result': 'saved',
                  },
                  {
                    'batchId': '客厅',
                    'medicineId': 'medicine',
                    'version': 2,
                    'quantity': 6,
                    'result': submitted.isEmpty ? 'pending' : 'saved',
                  },
                ],
              },
            },
            '/api/v1/families/stocktakes/session/items' => () {
              final items = jsonDecode(request.body)['items'] as List;
              submitted.addAll(items.map((item) => item['batchId'] as String));
              return {
                'results': [
                  for (final id in submitted)
                    {'batchId': id, 'outcome': 'saved'},
                ],
              };
            }(),
            _ => throw StateError(request.url.path),
          };
          return http.Response(
            jsonEncode(body),
            200,
            headers: {'content-type': 'application/json; charset=utf-8'},
          );
        }),
      );
      addTearDown(api.close);
      await tester.pumpWidget(
        MaterialApp(
          home: StocktakePage(
            repository: ApiMedicineRepository(
              api: api,
              localStore: MemoryInventoryLocalStore(),
            ),
            workflow: ApiWorkflowRepository(api: api),
            stocktakeId: 'session',
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('已保存'), findsOneWidget);
      final progress = find.byKey(const Key('stocktake-saved-progress'));
      expect(tester.widget<LinearProgressIndicator>(progress).value, 0.5);
      expect(find.text('已保存 1 / 2 批'), findsOneWidget);
      expect(find.textContaining('收纳盒'), findsOneWidget);
      expect(find.textContaining('客厅'), findsOneWidget);
      expect(find.textContaining('新增位置'), findsNothing);
      expect(find.byType(DropdownButtonFormField<String>), findsOneWidget);
      await tester.tap(find.byType(DropdownButtonFormField<String>));
      await tester.pumpAndSettle();
      await tester.tap(find.text('已处理').last);
      await tester.pumpAndSettle();
      expect(find.text('保留原数量，不再计入库存。'), findsOneWidget);
      await tester.tap(find.text('保存盘点结果'));
      await tester.pumpAndSettle();
      expect(submitted, ['客厅']);
      expect(find.text('已保存'), findsNWidgets(2));
      expect(tester.widget<LinearProgressIndicator>(progress).value, 1);
      expect(find.text('已保存 2 / 2 批'), findsOneWidget);
      expect(find.byType(DropdownButtonFormField<String>), findsNothing);
      expect(find.text('完成本次盘点'), findsOneWidget);
    },
  );
}
