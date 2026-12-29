import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter/cupertino.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:home_medicine_flutter/core/theme/app_theme.dart';
import 'package:home_medicine_flutter/data/api_client.dart';
import 'package:home_medicine_flutter/data/api_medicine_repository.dart';
import 'package:home_medicine_flutter/data/api_workflow_repository.dart';
import 'package:home_medicine_flutter/data/app_stores.dart';
import 'package:home_medicine_flutter/features/medicine/medicine_detail_api_page.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

Future<List<http.Request>> open(WidgetTester tester, {bool conflict = false, ThemeData? theme}) async {
  final requests = <http.Request>[];
  final medicine = {'id':'medicine','name':'合成测试药品','version':3,
    'batches':[{'id':'batch','quantity':2,'unit':'tube','lotNumber':'OLD',
      'expiry':{'value':'2027-12-31','precision':'day'},'openedState':'unknown','version':2}],
    'leaflet':{'reviewStatus':'unverified'}};
  final api = ApiClient(baseUrl:'https://synthetic.invalid',tokenProvider:() async => null,
    client:MockClient((request) async {
      requests.add(request);
      if (conflict && request.method == 'PUT' && jsonDecode(request.body)['version'] == 2) {
        (medicine['batches'] as List).first.addAll({'version':3,'quantity':8,'storageLocation':'卧室'});
        return http.Response(jsonEncode({'error':{'code':'VERSION_CONFLICT','message':'conflict'}}),409,headers:{'content-type':'application/json'});
      }
      Object data = medicine;
      if (request.url.path.endsWith('dosage-notes')) { data = {'notes':[]}; }
      else if (request.method == 'PUT' && request.url.path.endsWith('/batch')) {
        data = {'id':'batch',...jsonDecode(request.body) as Map<String,dynamic>};
      } else if (request.method == 'POST') {
        data = {'id':'new',...jsonDecode(request.body) as Map<String,dynamic>};
      }
      return http.Response(jsonEncode(data),200,headers:{'content-type':'application/json'});
    }));
  final repo = ApiMedicineRepository(api:api,localStore:MemoryInventoryLocalStore());
  await tester.pumpWidget(MaterialApp(theme: theme, locale:const Locale('zh','CN'),
    supportedLocales:const [Locale('zh','CN')],localizationsDelegates:GlobalMaterialLocalizations.delegates,
    home:MedicineDetailApiPage(repository:repo,workflow:ApiWorkflowRepository(api:api),medicineId:'medicine')));
  await tester.pumpAndSettle();
  return requests;
}
Finder field(String label) => find.byWidgetPredicate((w) => w is TextField && w.decoration?.labelText == label);
Future<void> tap(WidgetTester tester,String text) async {
  await Scrollable.ensureVisible(tester.element(find.text(text).first), alignment: .5);
  await tester.pumpAndSettle();
  await tester.tap(find.text(text).first);
  await tester.pumpAndSettle();
}
void main() {
  testWidgets('一加常规字号键盘弹出后数量、核对和保存可见，点击才写入', (tester) async {
    tester.view.physicalSize = const Size(384, 816);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final requests = await open(tester);
    await tap(tester, '修改库存批次');
    final quantity = field('数量（必填）');
    await tester.enterText(quantity, '3');
    tester.view.viewInsets = const FakeViewPadding(bottom: 330);
    tester.view.padding = const FakeViewPadding(top: 37);
    await tester.pumpAndSettle();
    for (final item in [quantity, find.text('原值 2支 → 新值 3支'), find.text('保存修改')]) {
      final rect = tester.getRect(item);
      expect(rect.top, greaterThanOrEqualTo(37));
      expect(rect.bottom, lessThanOrEqualTo(486));
      expect(item.hitTestable(), findsOneWidget);
    }
    expect(requests.where((r) => r.method != 'GET'), isEmpty);
    await tester.tap(find.text('保存修改'));
    await tester.pumpAndSettle();
    expect(requests.where((r) => r.method == 'PUT'), hasLength(1));
    expect(tester.takeException(), isNull);
  });

  testWidgets('窄屏放大字号时批次字段分行，键盘打开可滚到保存', (tester) async {
    tester.view.physicalSize = const Size(320, 720);
    tester.view.devicePixelRatio = 1;
    tester.platformDispatcher.textScaleFactorTestValue = 1.6;
    addTearDown(tester.view.reset);
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    final requests = await open(tester);
    await tap(tester, '修改库存批次');
    await tester.enterText(field('数量（必填）'), '3');
    tester.view.viewInsets = const FakeViewPadding(bottom: 310);
    await tester.pumpAndSettle();
    expect(
      tester.getBottomLeft(field('批号（选填）')).dy,
      lessThan(tester.getTopLeft(field('存放位置（选填）')).dy),
    );
    expect(requests.where((r) => r.method != 'GET'), isEmpty);
    await tap(tester, '保存修改');
    expect(requests.where((r) => r.method == 'PUT'), hasLength(1));
    expect(tester.takeException(), isNull);
  });

  for (final brightness in Brightness.values) {
    testWidgets('批次标题和有效期在 $brightness 下保持清晰', (tester) async {
      tester.platformDispatcher.platformBrightnessTestValue = brightness;
      addTearDown(tester.platformDispatcher.clearPlatformBrightnessTestValue);
      await open(tester, theme: appTheme(brightness: brightness));
      await tap(tester, '修改库存批次');
      for (final label in ['修改库存批次', '2027年12月31日']) {
        final text = find.text(label).last;
        final rich = tester.widget<RichText>(
          find.descendant(of: text, matching: find.byType(RichText)),
        );
        final background = CupertinoColors.secondarySystemBackground
            .resolveFrom(tester.element(text));
        final ink = Color.alphaBlend(rich.text.style!.color!, background);
        final ratio = (ink.computeLuminance() + .05) /
            (background.computeLuminance() + .05);
        expect(ratio < 1 ? 1 / ratio : ratio, greaterThanOrEqualTo(4.5),
            reason: label);
      }
    });
  }

  testWidgets('冲突重读同批次，草稿待确认且保留家人修改的位置', (tester) async {
    final requests = await open(tester, conflict:true);
    await tap(tester,'修改库存批次');
    await tester.enterText(field('数量（必填）'),'3');
    await tap(tester,'保存修改');
    expect(find.text('原值 8支 → 新值 3支'),findsOneWidget);
    expect(requests.where((r)=>r.method=='PUT'),hasLength(1));
    await tap(tester,'保存修改');
    final payload = jsonDecode(requests.lastWhere((r)=>r.method=='PUT').body);
    expect(payload['version'],3);
    expect(payload['quantity'],3);
    expect(payload['storageLocation'],'卧室');
  });


  testWidgets('tap batch shows live old and new values and cancel writes nothing', (tester) async {
    final requests = await open(tester);
    final row = find.byKey(const ValueKey('batch-row-batch'));
    await tester.ensureVisible(row);
    await tester.pumpAndSettle();
    await tester.tap(row);
    await tester.pumpAndSettle();
    await tester.enterText(field('数量（必填）'),'0');
    await tester.pump();
    expect(find.text('原值 2支 → 新值 0支'),findsOneWidget);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(requests.where((r)=>r.method!='GET'),isEmpty);
    expect(find.byKey(const Key('batch-quantity')),findsNothing);
  });

  testWidgets('日月来回切换后仍保存原来选择的日', (tester) async {
    final requests = await open(tester);
    await tap(tester, '修改库存批次');
    await tap(tester, '精确到月');
    expect(find.text('2027年12月'), findsOneWidget);
    await tap(tester, '精确到日');
    expect(find.text('2027年12月31日'), findsWidgets);
    expect(requests.where((r) => r.method != 'GET'), isEmpty);
    await tap(tester, '保存修改');
    final write = requests.singleWhere((r) => r.method == 'PUT');
    expect(jsonDecode(write.body)['expiry'], {'value': '2027-12-31', 'precision': 'day'});
  });

  testWidgets('批次有效期滚轮按标注精度显示，按月不出现日期列', (tester) async {
    final requests = await open(tester);
    await tap(tester, '修改库存批次');
    await tap(tester, '精确到月');
    await tap(tester, '2027年12月');
    final picker = find.byType(CupertinoDatePicker);
    expect(
      tester.widget<CupertinoDatePicker>(picker).mode,
      CupertinoDatePickerMode.monthYear,
    );
    await tap(tester, '取消');
    await tap(tester, '精确到日');
    await tap(tester, '2027年12月31日');
    expect(
      tester.widget<CupertinoDatePicker>(picker).mode,
      CupertinoDatePickerMode.date,
    );
    await tap(tester, '取消');
    expect(requests.where((r) => r.method == 'PUT'), isEmpty);
  });

  testWidgets('月份变动后切到日不补一号，改回月份保留已选月', (tester) async {
    final requests = await open(tester);
    await tap(tester, '修改库存批次');
    await tap(tester, '精确到月');
    await tap(tester, '2027年12月');
    tester.widget<CupertinoDatePicker>(find.byType(CupertinoDatePicker))
        .onDateTimeChanged(DateTime(2028, 2, 29));
    await tester.pump();
    await tap(tester, '确定');
    await tap(tester, '精确到日');
    expect(find.text('选择年月日'), findsOneWidget);
    await tap(tester, '保存修改');
    expect(find.byType(AlertDialog), findsOneWidget);
    expect(requests.where((r) => r.method != 'GET'), isEmpty);
    await tap(tester, '知道了');
    await tap(tester, '精确到月');
    expect(find.text('2028年2月'), findsOneWidget);
    await tap(tester, '保存修改');
    final write = requests.singleWhere((r) => r.method == 'PUT');
    expect(jsonDecode(write.body)['expiry'], {'value': '2028-02', 'precision': 'month'});
  });

  testWidgets('edit batch uses Chinese wheel and updates same batch', (tester) async {
    final requests = await open(tester);
    await tap(tester,'修改库存批次');
    await tester.enterText(field('数量（必填）'),'3');
    await tap(tester,'2027年12月31日');
    expect(find.byType(CupertinoDatePicker),findsOneWidget);
    tester.widget<CupertinoDatePicker>(find.byType(CupertinoDatePicker)).onDateTimeChanged(DateTime(2028,2,29));
    await tester.pump(); await tap(tester,'确定'); await tap(tester,'保存修改');
    final write = requests.singleWhere((r) => r.method == 'PUT');
    expect(write.url.path,endsWith('/batches/batch'));
    final payload = jsonDecode(write.body) as Map;
    expect(payload['quantity'],3); expect(payload['unit'],'tube');
    expect(payload['expiry'],{'value':'2028-02-29','precision':'day'});
    expect(payload['version'],2); expect(payload['lotNumber'],'OLD');
    expect(requests.where((r) => r.method == 'POST'),isEmpty);
  });
  testWidgets('new batch accepts mandatory fields without optional fields', (tester) async {
    final requests = await open(tester); await tap(tester,'新增一个批次');
    await tap(tester,'新增批次'); expect(find.byType(AlertDialog),findsOneWidget);
    await tap(tester,'知道了'); await tester.enterText(field('数量（必填）'),'1');
    await tap(tester,'新增批次'); expect(find.byType(AlertDialog),findsOneWidget);
    await tap(tester,'知道了'); await tap(tester,'选择年月日'); await tap(tester,'确定');
    await tap(tester,'新增批次');
    final payload = jsonDecode(requests.singleWhere((r) => r.method == 'POST').body) as Map;
    expect(payload['lotNumber'],isNull); expect(payload['storageLocation'],isNull);
    expect(payload['expiry']['precision'],'day');
  });
  testWidgets('purpose placeholder opens editable classification', (tester) async {
    final requests = await open(tester); await tap(tester,'用途待补充');
    await tap(tester,'过敏'); await tap(tester,'儿童'); await tap(tester,'保存分类');
    final payload = jsonDecode(requests.singleWhere((r) => r.method == 'PUT').body) as Map;
    expect(payload['purposeTags'],['allergy']); expect(payload['populationTags'],['child']);
    expect(payload['tagSource'],'manual');
  });
}
