import 'package:flutter/cupertino.dart'
    show
        CupertinoIcons,
        CupertinoColors,
        CupertinoButton,
        CupertinoNavigationBarBackButton;

import '../../core/widgets/health_ui.dart';
import '../../core/theme/app_colors.dart';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/theme/app_typography.dart';
import '../medicine/medicine_inventory_state.dart';
import '../../models/medicine_models.dart';
import '../../core/widgets/app_surfaces.dart';
import '../../data/api_client.dart';
import '../../core/widgets/apple_screen.dart';
import '../../data/api_workflow_repository.dart';
import '../../data/app_services.dart';

StockSignal _signal(Map<String, dynamic> item) => switch (item['type']) {
  'expired' => StockSignal.expired,
  'expiry_due' => StockSignal.due,
  'low_stock' => StockSignal.low,
  _ => StockSignal.check,
};

class PendingPage extends StatefulWidget {
  const PendingPage({
    super.key,
    required this.services,
    this.restockOnly = false,
    this.onBack,
  });
  final AppServices services;
  final bool restockOnly;
  final VoidCallback? onBack;
  @override
  State<PendingPage> createState() => _PendingPageState();
}

class _PendingPageState extends State<PendingPage> {
  Future<void>? loadFuture;
  FamilySettingsRecord? settings;
  List<Map<String, dynamic>> restock = const [];
  List<Map<String, dynamic>> pending = const [];
  Map<String, dynamic>? stocktake;
  Object? failure;
  bool openingStocktake = false;
  bool ready = false;
  String group = '全部';

  Future<List<Map<String, dynamic>>?> _remoteItems() async {
    try {
      return await widget.services.workflow!.pendingNotifications();
    } on ApiException catch (error) {
      if (error.statusCode == 403 && error.code == 'FORBIDDEN') return null;
      rethrow;
    }
  }

  int _loadSequence = 0;

  @override
  void initState() {
    super.initState();
    loadFuture = _load();
  }

  Future<void> _load() async {
    final sequence = ++_loadSequence;
    final api = widget.services.api!;
    final epoch = api.identityEpoch;
    final scope = api.identityState?.scopeSignal.value;
    bool current() =>
        mounted &&
        sequence == _loadSequence &&
        epoch == api.identityEpoch &&
        scope == api.identityState?.scopeSignal.value;
    try {
      if (widget.restockOnly) {
        final items = await widget.services.workflow!.listRestockItems();
        if (!current()) return;
        setState(() {
          restock = items;
          failure = null;
        });
      } else {
        final values = await Future.wait<Object?>([
          widget.services.medicines!.listMedicines(),
          widget.services.workflow!.getSettings(),
          widget.services.workflow!.listRestockItems(),
          widget.services.workflow!.currentStocktake(),
          _remoteItems(),
        ]);
        if (!current()) return;
        setState(() {
          settings = values[1] as FamilySettingsRecord;
          restock = values[2] as List<Map<String, dynamic>>;
          stocktake = values[3] as Map<String, dynamic>?;
          pending = inventoryChecks(
            values[0] as List<MedicineRecord>,
            values[4] as List<Map<String, dynamic>>? ?? const [],
          );
          ready = true;
          failure = null;
        });
      }
    } catch (error) {
      if (current()) {
        setState(() {
          failure = error;
          ready = false;
          restock = const [];
          pending = const [];
          stocktake = null;
        });
      }
    }
  }

  @override
  void dispose() {
    _loadSequence++;
    super.dispose();
  }

  Future<void> _setInterval(String value) async {
    try {
      settings = await widget.services.workflow!.updateSettings(
        FamilySettingsRecord(
          stocktakeInterval: value,
          lastStocktakeAt: settings?.lastStocktakeAt,
        ),
      );
      if (mounted) setState(() {});
    } catch (error) {
      if (mounted) _error(error);
    }
  }

  Future<void> _openStocktake() async {
    if (openingStocktake || !ready || failure != null) return;
    setState(() => openingStocktake = true);
    try {
      final current =
          stocktake ?? await widget.services.workflow!.startStocktake();
      final id = current['id'] as String?;
      if (id != null && mounted) {
        await context.push('/stocktake/$id');
        if (mounted) await _load();
      }
    } catch (error) {
      if (mounted) _error(error);
    } finally {
      if (mounted) setState(() => openingStocktake = false);
    }
  }

  Future<void> _updateRestock(Map<String, dynamic> item, String status) async {
    try {
      await widget.services.workflow!.updateRestockItem(
        item['id'] as String,
        status: status,
        version: item['version'] is int ? item['version']! as int : 1,
      );
      await _load();
    } catch (error) {
      if (mounted) _error(error);
    }
  }

  Future<void> _deleteRestock(Map<String, dynamic> item) async {
    try {
      await widget.services.workflow!.deleteRestockItem(item['id'] as String);
      await _load();
    } catch (error) {
      if (mounted) _error(error);
    }
  }

  String _category(Map<String, dynamic> item) => _signal(item).label;

  Widget _progress() {
    final items = (stocktake?['items'] as List?) ?? const [];
    final saved = items
        .whereType<Map>()
        .where((item) => item['result'] == 'saved')
        .length;
    return Padding(
      padding: const EdgeInsets.only(top: 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('已保存 $saved / ${items.length} 批', style: AppType.callout),
          if (items.isNotEmpty)
            LinearProgressIndicator(
              minHeight: 6,
              borderRadius: BorderRadius.circular(3),
              color: AppSemanticColors.systemBlue,
              value: saved / items.length,
              semanticsLabel: '已保存批次进度',
            ),
        ],
      ),
    );
  }

  Widget _summary() {
    final items = pending
        .where(
          (item) =>
              item['type'] != 'leaflet_missing' &&
              item['type'] != 'stocktake_due',
        )
        .toList();
    int count(String name) => items
        .where((item) => name == '全部' || _category(item) == name)
        .map((item) => item['medicineId'])
        .whereType<String>()
        .toSet()
        .length;
    final total = count('全部');
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          group == '全部' ? '需关注 $total 种' : '需关注 ${count(group)} / $total 种',
          style: AppType.largeTitle.copyWith(
            color: CupertinoColors.label.resolveFrom(context),
          ),
        ),
        const SizedBox(height: 16),
        StockSignalStrip(
          items: [
            for (final signal in StockSignal.values)
              (
                signal: signal,
                count: count(signal.label),
                selected: group == signal.label,
                key: ValueKey('attention-${signal.label}'),
              ),
          ],
          onSelect: (signal) => setState(
            () => group = group == signal.label ? '全部' : signal.label,
          ),
        ),
      ],
    );
  }

  void _error(Object error) =>
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(friendlyApiError(error))));

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: appleAppBar(
      widget.restockOnly ? '补货清单' : '关注',
      leading: widget.onBack == null
          ? null
          : CupertinoNavigationBarBackButton(onPressed: widget.onBack),
    ),
    body: AnimatedBuilder(
      animation: widget.services.medicines!,
      builder: (context, _) => RefreshIndicator(
        onRefresh: _load,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.fromLTRB(16, 14, 16, 24),
          children: [
            if (failure != null) ...[
              const SizedBox(height: 10),
              AppCard(
                color: AppSemanticColors.dangerLabel
                    .resolveFrom(context)
                    .withValues(alpha: .1),
                child: Text(friendlyApiError(failure!)),
              ),
            ],
            if (!widget.restockOnly) ...[
              if (!ready && failure == null)
                const Center(child: CircularProgressIndicator()),
              if (ready) ...[
                _summary(),
                const SizedBox(height: 12),
                AppCard(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              '家庭盘点',
                              style: AppType.title3.copyWith(
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                          ),
                          TextButton(
                            onPressed: () => _chooseInterval(context),
                            child: Text(
                              _intervalLabel(
                                settings?.stocktakeInterval ?? 'monthly',
                              ),
                            ),
                          ),
                        ],
                      ),
                      Text(
                        settings?.nextStocktakeAt == null
                            ? '建议定期核对批次余量'
                            : '下次盘点：${_formatDate(settings!.nextStocktakeAt!)}',
                      ),
                      for (final item in pending.where(
                        (item) => item['type'] == 'stocktake_due',
                      ))
                        Text(item['message'] as String? ?? '已到盘点时间'),
                      if (stocktake != null) _progress(),
                      const SizedBox(height: 10),
                      CupertinoButton(
                        minimumSize: const Size(48, 48),
                        padding: EdgeInsets.zero,
                        onPressed: openingStocktake || failure != null
                            ? null
                            : _openStocktake,
                        child: Row(
                          mainAxisAlignment: MainAxisAlignment.center,
                          children: [
                            const Icon(
                              CupertinoIcons.checkmark_square_fill,
                              size: 20,
                            ),
                            const SizedBox(width: 6),
                            Flexible(
                              child: Text(
                                stocktake == null ? '开始盘点' : '继续盘点',
                                style: AppType.headline,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 20),
                _PendingItems(
                  items: pending
                      .where(
                        (item) =>
                            item['type'] != 'leaflet_missing' &&
                            item['type'] != 'stocktake_due' &&
                            (group == '全部' || _category(item) == group),
                      )
                      .toList(),
                  onStocktake: _openStocktake,
                  onReturn: _load,
                ),
                const SizedBox(height: 12),
              ],
            ],
            _RestockSection(
              items: restock,
              onPurchased: (item) => _updateRestock(item, 'purchased'),
              onDismiss: (item) => _updateRestock(item, 'dismissed'),
              onDelete: _deleteRestock,
            ),
            if (!widget.restockOnly) ...[
              const SizedBox(height: 12),
              AppCard(
                child: ExpansionTile(
                  tilePadding: EdgeInsets.zero,
                  title: const Text('资料完善建议'),
                  children: [
                    _PendingItems(
                      items: pending
                          .where((item) => item['type'] == 'leaflet_missing')
                          .toList(),
                      onStocktake: _openStocktake,
                    ),
                  ],
                ),
              ),
              Padding(
                padding: const EdgeInsets.all(12),
                child: Text(
                  '库存记录仅供核对，不代表药品适合服用。',
                  style: AppType.subhead.copyWith(
                    color: AppSemanticColors.cabinetSecondary.resolveFrom(
                      context,
                    ),
                  ),
                ),
              ),
            ],
          ],
        ),
      ),
    ),
  );

  Future<void> _chooseInterval(BuildContext context) async {
    final selected = await showAppSheet<String>(
      context,
      title: '盘点频率',
      builder: (sheetContext) => Column(
        children: [
          for (final entry in const [
            ('weekly', '每周'),
            ('monthly', '每月'),
            ('disabled', '关闭定期盘点'),
          ])
            ListTile(
              title: Text(entry.$2),
              trailing: settings?.stocktakeInterval == entry.$1
                  ? Icon(
                      CupertinoIcons.check_mark,
                      color: AppSemanticColors.cabinetLink.resolveFrom(context),
                    )
                  : null,
              onTap: () => Navigator.pop(sheetContext, entry.$1),
            ),
        ],
      ),
    );
    if (selected != null) _setInterval(selected);
  }
}

class _PendingItems extends StatelessWidget {
  const _PendingItems({
    required this.items,
    required this.onStocktake,
    this.onReturn,
  });
  final Future<void> Function()? onReturn;
  final List<Map<String, dynamic>> items;
  final VoidCallback onStocktake;

  @override
  Widget build(BuildContext context) => AppCard(
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          '提醒明细',
          style: AppType.headline.copyWith(
            color: CupertinoColors.label.resolveFrom(context),
          ),
        ),
        if (items.isEmpty)
          const Padding(
            padding: EdgeInsets.only(top: 8),
            child: Text('目前没有需要处理的记录。'),
          )
        else
          for (final item in items) ...[
            if (item != items.first) const Divider(indent: 48),
            ListTile(
              leading: Icon(
                _signal(item).icon,
                color: _signal(item).tint,
                size: 23,
              ),
              titleTextStyle: AppType.headline.copyWith(
                color: CupertinoColors.label.resolveFrom(context),
              ),
              subtitleTextStyle: AppType.subhead.copyWith(
                color: AppSemanticColors.cabinetSecondary.resolveFrom(context),
              ),
              contentPadding: EdgeInsets.zero,
              title: Text(item['medicineName'] as String? ?? '家庭药箱'),
              subtitle: Text(item['message'] as String? ?? '请核对'),
              trailing: const Icon(CupertinoIcons.chevron_forward, size: 16),
              onTap: () async {
                final id = item['medicineId'] as String?;
                if (id == null && item['action'] == 'stocktake') {
                  onStocktake();
                } else if (item['action'] == 'restock') {
                  await context.push('/restock');
                  if (context.mounted) await onReturn?.call();
                } else if (id != null && id.isNotEmpty) {
                  await context.push('/medicine/$id');
                  if (context.mounted) await onReturn?.call();
                }
              },
            ),
          ],
      ],
    ),
  );
}

class _RestockSection extends StatelessWidget {
  const _RestockSection({
    required this.items,
    required this.onPurchased,
    required this.onDismiss,
    required this.onDelete,
  });
  final List<Map<String, dynamic>> items;
  final ValueChanged<Map<String, dynamic>> onPurchased;
  final ValueChanged<Map<String, dynamic>> onDismiss;
  final ValueChanged<Map<String, dynamic>> onDelete;

  @override
  Widget build(BuildContext context) => AppCard(
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text('家庭补货清单', style: Theme.of(context).textTheme.titleLarge),
        if (items.isEmpty)
          const Padding(
            padding: EdgeInsets.only(top: 8),
            child: Text('暂时没有待补货药品。'),
          )
        else
          ...items.map((item) {
            final needed = item['status'] == 'needed';
            return ListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(item['medicineName'] as String? ?? '药品'),
              subtitle: Text(
                item['desiredQuantity'] == null
                    ? '数量待确认 · ${_unit(item['unit'] as String?)}'
                    : '目标：${item['desiredQuantity']}${_unit(item['unit'] as String?)}',
              ),
              trailing: needed
                  ? PopupMenuButton<String>(
                      tooltip: '补货操作',
                      onSelected: (action) => action == 'purchased'
                          ? onPurchased(item)
                          : action == 'dismissed'
                          ? onDismiss(item)
                          : onDelete(item),
                      itemBuilder: (_) => const [
                        PopupMenuItem(value: 'purchased', child: Text('已购买')),
                        PopupMenuItem(value: 'dismissed', child: Text('暂不补货')),
                        PopupMenuItem(value: 'delete', child: Text('从清单移除')),
                      ],
                    )
                  : Text(item['status'] == 'purchased' ? '已购买' : '已忽略'),
            );
          }),
        if (items.any((item) => item['status'] == 'needed'))
          Text(
            '标记已购买不会增加库存；收到新药后请通过“新增批次”入库。',
            style: TextStyle(
              color: AppSemanticColors.cabinetSecondary.resolveFrom(context),
            ),
          ),
      ],
    ),
  );
}

String _unit(String? unit) => switch (unit) {
  'tablet' => '片',
  'capsule' => '粒',
  'sachet' => '袋',
  'bottle' => '瓶',
  'box' => '盒',
  _ => '份',
};

String _intervalLabel(String interval) => switch (interval) {
  'weekly' => '每周',
  'disabled' => '已关闭',
  _ => '每月',
};

String _formatDate(String value) =>
    value.length >= 10 ? value.substring(0, 10) : value;
