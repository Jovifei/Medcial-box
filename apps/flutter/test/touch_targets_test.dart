// D1 触控目标回归：三个控件的命中区/语义框至少 44x44 逻辑像素，
// 且图标位置与原有行为保持不变。
import 'dart:convert';

import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:home_medicine_flutter/core/theme/app_theme.dart';
import 'package:home_medicine_flutter/data/api_auth_repository.dart';
import 'package:home_medicine_flutter/data/api_client.dart';
import 'package:home_medicine_flutter/data/api_medicine_repository.dart';
import 'package:home_medicine_flutter/data/api_workflow_repository.dart';
import 'package:home_medicine_flutter/data/app_stores.dart';
import 'package:home_medicine_flutter/features/home/production_shell.dart';
import 'package:home_medicine_flutter/features/medicine/medicine_detail_api_page.dart';
import 'package:home_medicine_flutter/features/medicine/medicine_entry_api_page.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

http.Response _json(Object value) => http.Response.bytes(
  utf8.encode(jsonEncode(value)),
  200,
  headers: {'content-type': 'application/json'},
);

Map<String, Object?> _medicineJson(
  String id,
  String name,
  String stock, {
  bool knownDate = false,
}) => {
  'id': id,
  'name': name,
  'specification': '合成规格 20 粒 / 盒',
  'manufacturer': '合成厂家',
  'activeIngredients': ['合成成分'],
  'leaflet': {'reviewStatus': 'verified'},
  'stockStatus': {'state': stock},
  'expiryState': {'state': knownDate ? 'normal' : 'unknown'},
  'batches': [
    {
      'id': 'batch-$id',
      'quantity': 1,
      'unit': 'box',
      'storageLocation': '客厅药箱',
      if (knownDate) 'expiry': {'value': '2027-12-31', 'precision': 'day'},
      if (knownDate) 'managementExpiryDate': '2027-12-31',
      'managementExpiryState': {'state': knownDate ? 'normal' : 'unknown'},
    },
  ],
};

ApiClient _cabinetApi({
  String Function()? stockName,
  List<Map<String, Object?>>? medicines,
}) => ApiClient(
  baseUrl: 'https://synthetic.invalid',
  tokenProvider: () async => 'synthetic-token',
  client: MockClient((request) async {
    switch (request.url.path) {
      case '/api/v1/families/current':
        return _json({
          'family': {'id': 'family-a', 'name': '小家的药箱', 'role': 'owner'},
        });
      case '/api/v1/notifications/pending':
        return _json({
          'items': [
            {'type': 'low_stock', 'medicineId': 'low'},
          ],
        });
      case '/api/v1/medicines':
        return _json({
          'medicines':
              medicines ??
              [
                _medicineJson(
                  'normal',
                  stockName?.call() ?? '合成常备药品',
                  'normal',
                  knownDate: true,
                ),
                _medicineJson('low', '合成库存不足药品', 'low', knownDate: true),
                _medicineJson('unknown', '合成很长药品名称用于验证大字号完整阅读', 'normal'),
              ],
        });
      default:
        throw StateError('Unexpected synthetic request ${request.url}');
    }
  }),
);

Future<void> _mountCabinet(
  WidgetTester tester,
  ApiClient api, {
  double width = 390,
  double scale = 1,
}) async {
  tester.view.physicalSize = Size(width, 844);
  tester.view.devicePixelRatio = 1;
  tester.platformDispatcher.textScaleFactorTestValue = scale;
  addTearDown(tester.view.reset);
  addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
  final store = MemoryInventoryLocalStore();
  await tester.pumpWidget(
    MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: appTheme(),
      builder: (context, child) =>
          CupertinoTheme(data: cupertinoTheme(), child: child!),
      home: Scaffold(
        backgroundColor: appTheme().scaffoldBackgroundColor,
        body: CabinetHomePage(
          repository: ApiMedicineRepository(api: api, localStore: store),
          familyRepository: ApiFamilyRepository(api: api, localStore: store),
          workflow: ApiWorkflowRepository(api: api),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
  expect(tester.takeException(), isNull);
}

void main() {
  testWidgets('常规字号的录入按钮位于标题栏，不拦截库存行的点击', (tester) async {
    final api = _cabinetApi();
    addTearDown(api.close);
    await _mountCabinet(tester, api, width: 384);

    final list = tester.getRect(find.byType(ListView).first);
    final entry = tester.getRect(find.byKey(const Key('cabinet-add')));
    expect(entry.bottom, lessThanOrEqualTo(list.top));
    expect(entry.height, greaterThanOrEqualTo(48));
    expect(entry.width, greaterThanOrEqualTo(48));
    expect(find.text('药箱'), findsOneWidget);
    expect(find.text('录入').hitTestable(), findsOneWidget);
  });

  testWidgets('位置、过期筛选和展开行按同一批次显示，待核对归入需要关注', (tester) async {
    final api = _cabinetApi(
      medicines: [
        {
          ..._medicineJson('multi', '合成双位置', 'normal'),
          'batches': [
            {
              'id': 'bad',
              'quantity': 1,
              'unit': 'box',
              'storageLocation': '卧室',
              'managementExpiryDate': '2026-01-01',
              'managementExpiryState': {'state': 'expired'},
            },
            {
              'id': 'good',
              'quantity': 6,
              'unit': 'box',
              'storageLocation': '客厅',
              'managementExpiryDate': '2028-12-01',
              'managementExpiryState': {'state': 'ok'},
            },
          ],
        },
        {
          ..._medicineJson('unknown', '余量未填', 'unknown'),
          'batches': [
            {
              'id': 'other',
              'quantity': null,
              'unit': 'box',
              'storageLocation': '书房',
              'managementExpiryDate': '2028-12-01',
              'managementExpiryState': {'state': 'ok'},
            },
          ],
        },
      ],
    );
    addTearDown(api.close);
    await _mountCabinet(tester, api);
    expect(find.text('其他库存'), findsNothing);
    expect(find.text('2 项'), findsOneWidget);
    expect(find.textContaining('卧室 / 客厅'), findsOneWidget);
    expect(find.text('最早 2026-01-01 · 卧室'), findsOneWidget);
    void checkSmallText(Color text, Color background) {
      final foreground = Color.alphaBlend(text, background).computeLuminance();
      final surface = background.computeLuminance();
      final ratio = (foreground + .05) / (surface + .05);
      expect(ratio < 1 ? 1 / ratio : ratio, greaterThanOrEqualTo(4.5));
    }

    checkSmallText(
      tester.widget<Text>(find.textContaining('共 2 种')).style!.color!,
      CupertinoColors.white,
    );
    checkSmallText(
      tester.widget<Text>(find.text('共 2 处')).style!.color!,
      CupertinoColors.secondarySystemBackground.color,
    );
    await tester.enterText(find.byType(CupertinoSearchTextField), '客厅');
    await tester.pumpAndSettle();
    expect(find.text('此处 6盒'), findsOneWidget);
    expect(find.text('最早 2028-12-01'), findsOneWidget);
    expect(find.textContaining('卧室另有已过期批次'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('places-multi')));
    await tester.pumpAndSettle();
    expect(find.text('已过期 · 2026-01-01'), findsOneWidget);
    expect(find.text('1盒'), findsOneWidget);
    expect(find.text('6盒'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('risk-expired')));
    await tester.pumpAndSettle();
    expect(find.text('合成双位置'), findsNothing);
    await tester.enterText(find.byType(CupertinoSearchTextField), '卧室');
    await tester.pumpAndSettle();
    final badge = tester.widget<Badge>(find.byType(Badge).first);
    checkSmallText(badge.textColor!, badge.backgroundColor!);
    expect(find.text('此处 1盒'), findsOneWidget);
    expect(find.text('最早 2026-01-01'), findsOneWidget);
  });

  testWidgets('回到前台只刷新可见药箱，保留搜索并等待上层编辑结束', (tester) async {
    var reads = 0;
    final api = _cabinetApi(stockName: () => '常备药品 ${++reads}');
    addTearDown(api.close);
    await _mountCabinet(tester, api);
    final search = find.byType(CupertinoSearchTextField);
    await tester.enterText(search, '常备');
    await tester.pumpAndSettle();
    expect(find.text('常备药品 1'), findsOneWidget);

    Future<void> resume({bool fromBackground = true}) async {
      for (final state in [
        AppLifecycleState.inactive,
        if (fromBackground) ...[
          AppLifecycleState.hidden,
          AppLifecycleState.paused,
          AppLifecycleState.hidden,
          AppLifecycleState.inactive,
        ],
        AppLifecycleState.resumed,
      ]) {
        tester.binding.handleAppLifecycleStateChanged(state);
      }
      await tester.pumpAndSettle();
    }

    await resume(fromBackground: false);
    expect(reads, 1);
    await resume();
    expect(reads, 2);
    expect(find.text('常备药品 2'), findsOneWidget);
    expect(
      tester.widget<CupertinoSearchTextField>(search).controller!.text,
      '常备',
    );

    final editor = showDialog<void>(
      context: tester.element(search),
      builder: (_) => const AlertDialog(content: TextField()),
    );
    await tester.pumpAndSettle();
    final field = find.descendant(
      of: find.byType(AlertDialog),
      matching: find.byType(TextField),
    );
    await tester.enterText(field, '未保存的数量');
    await resume();
    expect(reads, 2);
    expect(find.text('未保存的数量'), findsOneWidget);
    Navigator.pop(tester.element(field));
    await editor;
    await tester.pumpAndSettle();
    expect(reads, 3);
    expect(find.text('常备药品 3'), findsOneWidget);
  });

  testWidgets('搜索清除按钮 ≥44x44、图标位置与原状一致且仍清除搜索', (tester) async {
    final api = _cabinetApi();
    addTearDown(api.close);
    await _mountCabinet(tester, api);

    await tester.enterText(find.byType(CupertinoSearchTextField), '客厅');
    await tester.pumpAndSettle();

    final clear = find.byKey(const Key('cabinet-search-clear'));
    expect(clear, findsOneWidget);
    for (final label in ['清除搜索', '清除全部筛选']) {
      final button = find.bySemanticsLabel(label);
      expect(button, findsOneWidget);
      expect(
        tester.getSemantics(button),
        isSemantics(label: label, isButton: true, hasTapAction: true),
      );
    }
    expect(tester.getSize(clear).width, greaterThanOrEqualTo(44));
    expect(tester.getSize(clear).height, greaterThanOrEqualTo(44));

    final fieldRect = tester.getRect(find.byType(CupertinoSearchTextField));
    final iconRect = tester.getRect(
      find.descendant(of: clear, matching: find.byType(Icon)),
    );
    expect(iconRect.width, closeTo(18, 0.1));
    // 原自带清除图标中心距输入框右缘 14dp（5dp 后缀内边距 + 9dp 半图标）。
    expect(fieldRect.right - iconRect.center.dx, closeTo(14, 0.5));
    expect(iconRect.center.dy, closeTo(fieldRect.center.dy, 0.5));

    // 后缀原有的 23dp 占位由右内边距补回，文字不会排到图标下面。
    final field = tester.widget<CupertinoSearchTextField>(
      find.byType(CupertinoSearchTextField),
    );
    expect((field.padding as EdgeInsets).right, closeTo(31, 0.1));
    expect(
      tester.getRect(find.byType(EditableText)).right,
      lessThanOrEqualTo(iconRect.left + 0.5),
    );

    final controller = field.controller!;
    await tester.tap(clear);
    await tester.pumpAndSettle();
    expect(controller.text, isEmpty);
    expect(find.text('共 3 种 · 到期优先'), findsOneWidget);
    expect(find.byKey(const Key('cabinet-search-clear')), findsNothing);
    expect(
      (tester
                  .widget<CupertinoSearchTextField>(
                    find.byType(CupertinoSearchTextField),
                  )
                  .padding
              as EdgeInsets)
          .right,
      closeTo(8, 0.1),
    );
    expect(tester.takeException(), isNull);
  });

  testWidgets('320dp、200% 字号下清除按钮仍 ≥44x44 且无溢出', (tester) async {
    final api = _cabinetApi();
    addTearDown(api.close);
    await _mountCabinet(tester, api, width: 320, scale: 2);
    expect(
      tester.getBottomRight(find.byKey(const Key('cabinet-add'))).dy,
      lessThanOrEqualTo(tester.getTopLeft(find.byType(ListView).first).dy),
    );

    await tester.enterText(find.byType(CupertinoSearchTextField), '客厅');
    await tester.pumpAndSettle();

    final clear = find.byKey(const Key('cabinet-search-clear'));
    expect(clear, findsOneWidget);
    expect(tester.getSize(clear).width, greaterThanOrEqualTo(44));
    expect(tester.getSize(clear).height, greaterThanOrEqualTo(44));

    final fieldRect = tester.getRect(find.byType(CupertinoSearchTextField));
    final iconRect = tester.getRect(
      find.descendant(of: clear, matching: find.byType(Icon)),
    );
    expect(iconRect.width, closeTo(36, 0.1));
    expect(fieldRect.right - iconRect.center.dx, closeTo(5 + 18, 0.5));
    expect(
      (tester
                  .widget<CupertinoSearchTextField>(
                    find.byType(CupertinoSearchTextField),
                  )
                  .padding
              as EdgeInsets)
          .right,
      closeTo(13 + 36, 0.5),
    );
    expect(tester.takeException(), isNull);
  });

  testWidgets('详情更多操作 ≥44x44，图标贴右且仍打开原菜单', (tester) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final api = ApiClient(
      baseUrl: 'https://synthetic.invalid',
      tokenProvider: () async => null,
      client: MockClient(
        (request) async => http.Response(
          jsonEncode(
            request.url.path.endsWith('dosage-notes')
                ? {'notes': []}
                : {
                    'id': 'medicine',
                    'name': '合成药品',
                    'batches': [
                      {
                        'id': 'batch-a',
                        'quantity': 3,
                        'unit': 'box',
                        'managementExpiryDate': '2027-04-30',
                        'expiry': {'value': '2027-04', 'precision': 'month'},
                      },
                    ],
                    'stockStatus': {
                      'state': 'low',
                      'quantity': 3,
                      'unit': 'box',
                    },
                    'lowStockThreshold': {'quantity': 3, 'unit': 'box'},
                    'leaflet': {'reviewStatus': 'unverified'},
                  },
          ),
          200,
          headers: {'content-type': 'application/json'},
        ),
      ),
    );
    addTearDown(api.close);
    await tester.pumpWidget(
      MaterialApp(
        home: MedicineDetailApiPage(
          repository: ApiMedicineRepository(
            api: api,
            localStore: MemoryInventoryLocalStore(),
          ),
          workflow: ApiWorkflowRepository(api: api),
          medicineId: 'medicine',
        ),
      ),
    );
    await tester.pumpAndSettle();

    final more = find.byKey(const Key('medicine-detail-more'));
    expect(more, findsOneWidget);
    final box = tester.getRect(more);
    expect(box.width, greaterThanOrEqualTo(44));
    expect(box.height, greaterThanOrEqualTo(44));
    final icon = tester.getRect(
      find.descendant(of: more, matching: find.byType(Icon)),
    );
    // 图标仍贴按钮右缘（原 22dp 图标同样贴右）。
    expect(box.right - icon.center.dx, closeTo(11, 0.5));
    expect(icon.center.dy, closeTo(box.center.dy, 0.5));

    await tester.tap(more);
    await tester.pumpAndSettle();
    expect(find.text('更多操作'), findsOneWidget);
    expect(find.text('归档药品'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('添加药品返回 ≥50x44，点击仍返回上一页', (tester) async {
    tester.view.physicalSize = const Size(360, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final navigator = GlobalKey<NavigatorState>();
    final api = ApiClient(
      baseUrl: 'https://synthetic.invalid',
      tokenProvider: () async => null,
      client: MockClient((request) async {
        throw StateError(
          'No network expected: ${request.method} ${request.url}',
        );
      }),
    );
    addTearDown(api.close);
    final store = MemoryInventoryLocalStore();
    await tester.pumpWidget(
      MaterialApp(
        navigatorKey: navigator,
        theme: appTheme(),
        home: Scaffold(
          body: Center(
            child: FilledButton(
              onPressed: () => navigator.currentState!.push(
                MaterialPageRoute<void>(
                  builder: (_) => MedicineEntryApiPage(
                    repository: ApiMedicineRepository(
                      api: api,
                      localStore: store,
                    ),
                    workflow: ApiWorkflowRepository(api: api),
                    localStore: store,
                  ),
                ),
              ),
              child: const Text('打开测试录入页'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('打开测试录入页'));
    await tester.pumpAndSettle();

    final back = find.byKey(const Key('medicine-entry-back-leading'));
    expect(back, findsOneWidget);
    final size = tester.getSize(back);
    expect(size.width, greaterThanOrEqualTo(44));
    expect(size.height, greaterThanOrEqualTo(44));

    await tester.tap(find.byType(CupertinoNavigationBarBackButton));
    await tester.pumpAndSettle();
    expect(find.byType(MedicineEntryApiPage), findsNothing);
    expect(find.text('打开测试录入页'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
