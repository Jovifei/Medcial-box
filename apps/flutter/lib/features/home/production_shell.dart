import 'dart:async';

import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';

import '../../core/theme/app_spacing.dart';
import '../../core/theme/app_colors.dart';
import '../../core/theme/app_typography.dart';
import '../../core/widgets/app_surfaces.dart';
import '../../core/widgets/health_ui.dart';
import '../../core/widgets/apple_list_row.dart';
import '../../core/widgets/medicine_tags.dart';
import '../../core/widgets/private_medicine_image.dart';
import '../../data/api_auth_repository.dart';
import '../../data/api_client.dart';
import '../../data/api_medicine_repository.dart';
import '../../data/api_workflow_repository.dart';
import '../../data/app_services.dart';
import '../../models/medicine_models.dart';
import '../my/my_page.dart';
import '../medicine/archived_medicines_page.dart';
import '../medicine/medicine_inventory_state.dart';
import '../pending/pending_page.dart';

class ProductionShell extends StatefulWidget {
  const ProductionShell({
    super.key,
    required this.services,
    this.initialTab = 0,
    this.initialFamilyManagement = false,
  });
  final AppServices services;
  final int initialTab;
  final bool initialFamilyManagement;

  @override
  State<ProductionShell> createState() => _ProductionShellState();
}

class _ProductionShellState extends State<ProductionShell>
    with WidgetsBindingObserver {
  int selectedIndex = 0;
  int cabinetRefreshVersion = 0;
  int familyManagementRequest = 0;

  void _closeAttention() => setState(() {
    selectedIndex = 0;
    cabinetRefreshVersion++;
  });

  @override
  void initState() {
    super.initState();
    selectedIndex = widget.initialTab.clamp(0, 2).toInt();
    if (widget.initialFamilyManagement) familyManagementRequest++;
    WidgetsBinding.instance.addObserver(this);
    unawaited(_refreshReminders());
  }

  @override
  void didUpdateWidget(covariant ProductionShell oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.initialTab != widget.initialTab) {
      if (selectedIndex == 1) cabinetRefreshVersion++;
      selectedIndex = widget.initialTab.clamp(0, 2).toInt();
    }
    if (oldWidget.initialFamilyManagement != widget.initialFamilyManagement &&
        widget.initialFamilyManagement) {
      selectedIndex = 2;
      familyManagementRequest++;
    }
  }

  Future<void> _refreshReminders() async {
    try {
      await widget.services.reminders.resume(widget.services.medicines!);
      await widget.services.plans!.onChanged?.call();
    } catch (_) {
      /* Notification permission failures do not block inventory. */
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) unawaited(_refreshReminders());
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => PopScope(
    canPop: selectedIndex != 1,
    onPopInvokedWithResult: (didPop, _) {
      if (!didPop && selectedIndex == 1) _closeAttention();
    },
    child: Scaffold(
      body: IndexedStack(
        index: selectedIndex,
        children: [
          CabinetHomePage(
            repository: widget.services.medicines!,
            familyRepository: widget.services.families!,
            workflow: widget.services.workflow!,
            imageLoader: widget.services.privateMedicineImages,
            refreshVersion: cabinetRefreshVersion,
            active: selectedIndex == 0,
            onAttention: () => setState(() => selectedIndex = 1),
            onManageFamily: () => setState(() {
              selectedIndex = 2;
              familyManagementRequest++;
            }),
          ),
          if (selectedIndex == 1)
            PendingPage(services: widget.services, onBack: _closeAttention)
          else
            const SizedBox.shrink(),
          MyPage(
            services: widget.services,
            familyManagementRequest: familyManagementRequest,
          ),
        ],
      ),
      bottomNavigationBar: CupertinoTabBar(
        inactiveColor: AppSemanticColors.cabinetSecondary.resolveFrom(context),
        // iOS 底部栏：半透明真模糊（栏内建 BackdropFilter）+ 线性图标 + 触感反馈。
        backgroundColor:
            MediaQuery.platformBrightnessOf(context) == Brightness.dark
            ? const Color(0xC8161616)
            : const Color(0xD9FFFFFF),
        currentIndex: selectedIndex,
        onTap: (index) {
          HapticFeedback.selectionClick();
          setState(() {
            if (selectedIndex == 1 && index != 1) cabinetRefreshVersion++;
            selectedIndex = index;
          });
        },
        items: const [
          BottomNavigationBarItem(
            icon: Icon(CupertinoIcons.archivebox, size: 24),
            activeIcon: Icon(CupertinoIcons.archivebox_fill, size: 24),
            label: '药箱',
          ),
          BottomNavigationBarItem(
            icon: Icon(CupertinoIcons.bell, size: 24),
            activeIcon: Icon(CupertinoIcons.bell_fill, size: 24),
            label: '关注',
          ),
          BottomNavigationBarItem(
            icon: Icon(CupertinoIcons.person, size: 24),
            activeIcon: Icon(CupertinoIcons.person_fill, size: 24),
            label: '我的',
          ),
        ],
      ),
    ),
  );
}

List<BatchRecord> _locationBatches(MedicineRecord medicine, String keyword) {
  final query = keyword.trim().toLowerCase();
  if (query.isEmpty) return const [];
  return activeInventoryBatches(medicine)
      .where(
        (b) => (b.storageLocation ?? '').trim().toLowerCase().contains(query),
      )
      .toList();
}

bool _needsAttention(MedicineRecord medicine) =>
    medicineAttention(medicine) != null || inventoryNeedsCheck(medicine);

class CabinetHomePage extends StatefulWidget {
  const CabinetHomePage({
    super.key,
    required this.repository,
    required this.familyRepository,
    required this.workflow,
    this.imageLoader,
    this.onAttention,
    this.onManageFamily,
    this.refreshVersion = 0,
    this.active = true,
  });
  final ApiMedicineRepository repository;
  final ApiFamilyRepository familyRepository;
  final ApiWorkflowRepository workflow;
  final PrivateMedicineImageLoader? imageLoader;
  final VoidCallback? onAttention;
  final VoidCallback? onManageFamily;
  final int refreshVersion;
  final bool active;

  @override
  State<CabinetHomePage> createState() => _CabinetHomePageState();
}

enum MedicineFilter {
  all,
  expiry,
  expired,
  expiring,
  lowStock,
  missingInfo,
  unknown,
}

class _CabinetHomePageState extends State<CabinetHomePage> {
  late PrivateMedicineImageLoader imageLoader;
  int _loadSequence = 0;
  late final AppLifecycleListener _lifecycle;
  bool _refreshOnReturn = false;
  List<Map<String, dynamic>>? attention;
  bool attentionUnavailable = false;
  final searchController = TextEditingController();
  String keyword = '';
  String sortOrder = 'expiry';
  MedicineFilter filter = MedicineFilter.all;
  Future<void>? initialLoad;
  FamilyRecord? family;
  Object? failure;
  bool loading = true;
  bool openingEntry = false;

  Future<void> _openEntry() async {
    if (openingEntry) return;
    openingEntry = true;
    try {
      await context.push('/medicine/new');
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(const SnackBar(content: Text('暂时无法打开录入页，请重试。')));
      }
    } finally {
      openingEntry = false;
    }
  }

  // 人群 / 用途标签多选筛选（S5-D）：空集合 = 不筛选；同维度任一命中即匹配。
  final Set<String> selectedPopulations = <String>{};
  final Set<String> selectedPurposes = <String>{};
  static const _purposeLabels = medicinePurposeLabels;

  /// 已生效的筛选/排序条件数（用于导航栏徽标）。
  int get _filterCount =>
      (filter == MedicineFilter.all ? 0 : 1) +
      selectedPurposes.length +
      selectedPopulations.length +
      (sortOrder == 'expiry' ? 0 : 1);

  String get _sortLabel => switch (sortOrder) {
    'name' => '药名排序',
    'recent' => '最近录入',
    _ => '到期优先',
  };

  String get _filterSummary => [
    if (keyword.isNotEmpty) '搜索“$keyword”',
    if (filter != MedicineFilter.all)
      switch (filter) {
        MedicineFilter.expiry => '临期/过期',
        MedicineFilter.expired => '已过期',
        MedicineFilter.expiring => '临期',
        MedicineFilter.lowStock => '库存不足',
        MedicineFilter.missingInfo => '待补资料',
        MedicineFilter.unknown => '数量/日期未知',
        MedicineFilter.all => '',
      },
    ...selectedPurposes.map((value) => _purposeLabels[value] ?? value),
    ...selectedPopulations.map((value) => value == 'child' ? '儿童' : '成人'),
  ].join(' · ');

  void _clearSearchAndFilters() {
    searchController.clear();
    setState(() {
      keyword = '';
      filter = MedicineFilter.all;
      selectedPopulations.clear();
      selectedPurposes.clear();
      sortOrder = 'expiry';
    });
  }

  @override
  void initState() {
    super.initState();
    _lifecycle = AppLifecycleListener(
      onRestart: () {
        _refreshOnReturn = true;
        _refreshIfVisible();
      },
    );
    imageLoader =
        widget.imageLoader ?? PrivateMedicineImageLoader(widget.workflow.api);
    initialLoad = _load();
  }

  // 详情或编辑弹层仍在前面时，等路由重新可见再读，避免覆盖草稿。
  void _refreshIfVisible() {
    if (!_refreshOnReturn ||
        !widget.active ||
        ModalRoute.isCurrentOf(context) == false) {
      return;
    }
    initialLoad = _load();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _refreshIfVisible();
  }

  @override
  void didUpdateWidget(covariant CabinetHomePage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.imageLoader != widget.imageLoader ||
        oldWidget.workflow.api != widget.workflow.api) {
      if (oldWidget.imageLoader == null) imageLoader.dispose();
      imageLoader =
          widget.imageLoader ?? PrivateMedicineImageLoader(widget.workflow.api);
    }
    if (oldWidget.repository != widget.repository ||
        oldWidget.familyRepository != widget.familyRepository ||
        oldWidget.workflow != widget.workflow) {
      family = null;
      attention = null;
      attentionUnavailable = false;
      failure = null;
      initialLoad = _load();
    } else if (oldWidget.refreshVersion != widget.refreshVersion) {
      initialLoad = _load();
    } else if (!oldWidget.active && widget.active) {
      _refreshIfVisible();
    }
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    _loadSequence++;
    searchController.dispose();
    if (widget.imageLoader == null) imageLoader.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    _refreshOnReturn = false;
    final sequence = ++_loadSequence;
    if (mounted) {
      setState(() {
        loading = true;
        failure = null;
      });
    }
    final api = widget.workflow.api;
    final epoch = api.identityEpoch;
    final scope = api.identityState?.scopeSignal.value;
    bool current() =>
        mounted &&
        sequence == _loadSequence &&
        epoch == api.identityEpoch &&
        scope == api.identityState?.scopeSignal.value;
    final pending = widget.workflow
        .pendingNotifications()
        .then<List<Map<String, dynamic>>?>(
          (value) => value,
          onError: (Object error) =>
              error is ApiException &&
                  error.statusCode == 403 &&
                  error.code == 'FORBIDDEN'
              ? <Map<String, dynamic>>[]
              : null,
        );
    try {
      final values = await Future.wait<Object>([
        widget.repository.listMedicines(),
        widget.familyRepository.getCurrentFamily(),
      ]);
      final items = await pending;
      if (current()) {
        setState(() {
          family = values[1] as FamilyRecord;
          attention = items == null
              ? null
              : inventoryChecks(values[0] as List<MedicineRecord>, items);
          attentionUnavailable = items == null;
          failure = null;
          loading = false;
        });
      }
    } catch (error) {
      await pending;
      if (current()) {
        setState(() {
          failure = error;
          loading = false;
        });
      }
    }
  }

  bool _needsInfo(MedicineRecord medicine) =>
      medicine.specification == null ||
      medicine.manufacturer == null ||
      medicine.activeIngredients.isEmpty ||
      medicine.leaflet.reviewStatus == 'unverified';

  List<MedicineRecord> get _matchedMedicines {
    final result = widget.repository.medicines.where((medicine) {
      final query = keyword.toLowerCase();
      final matchesQuery =
          query.isEmpty ||
          [
            medicine.name,
            medicine.specification ?? '',
            medicine.manufacturer ?? '',
            medicine.purpose,
            ...medicine.activeIngredients,
            ...activeInventoryBatches(medicine)
                .map((batch) => batch.storageLocation ?? ''),
          ].any((value) => value.toLowerCase().contains(query));
      if (!matchesQuery) return false;
      if (selectedPopulations.isNotEmpty &&
          !medicine.populationTags.any(
            (tag) => selectedPopulations.contains(tag),
          )) {
        return false;
      }
      if (selectedPurposes.isNotEmpty &&
          !medicine.purposeTags.any((tag) => selectedPurposes.contains(tag))) {
        return false;
      }
      return true;
    }).toList();
    String? expiry(MedicineRecord medicine) {
      final local = _locationBatches(medicine, keyword);
      final dates =
          (local.isEmpty ? medicine.batches : local)
              .where((batch) => batch.dispositionStatus != 'handled')
              .map((batch) => batch.managementExpiryDate)
              .whereType<String>()
              .toList()
            ..sort();
      return dates.isEmpty ? null : dates.first;
    }

    result.sort((a, b) {
      final left = sortOrder == 'recent'
          ? a.createdAt
          : sortOrder == 'name'
          ? a.name
          : expiry(a);
      final right = sortOrder == 'recent'
          ? b.createdAt
          : sortOrder == 'name'
          ? b.name
          : expiry(b);
      if (left == null) return right == null ? a.name.compareTo(b.name) : 1;
      if (right == null) return -1;
      return sortOrder == 'recent'
          ? right.compareTo(left)
          : left.compareTo(right);
    });
    return result;
  }

  List<Map<String, dynamic>> get _actionable => (attention ?? const [])
      .where((item) => item['type'] != 'leaflet_missing')
      .toList();

  bool _matches(MedicineRecord medicine, MedicineFilter criterion) {
    final local = _locationBatches(medicine, keyword);
    final batches = local.isEmpty ? activeInventoryBatches(medicine) : local;
    final scoped = local.isEmpty ? medicine : medicine.copyWith(batches: local);
    return switch (criterion) {
      MedicineFilter.all => true,
      MedicineFilter.expired => batches.any((b) => b.isExpired),
      MedicineFilter.expiring => batches.any(isExpiringBatch),
      MedicineFilter.expiry =>
        _matches(medicine, MedicineFilter.expired) ||
            _matches(medicine, MedicineFilter.expiring),
      MedicineFilter.lowStock =>
        (batches.isNotEmpty && medicine.stockStatus == 'low') ||
            medicineIsExhausted(scoped),
      MedicineFilter.missingInfo => _needsInfo(medicine),
      MedicineFilter.unknown => inventoryNeedsCheck(scoped),
    };
  }

  Widget _risks(List<MedicineRecord> matches) {
    const criteria = {
      StockSignal.expired: MedicineFilter.expired,
      StockSignal.due: MedicineFilter.expiring,
      StockSignal.low: MedicineFilter.lowStock,
      StockSignal.check: MedicineFilter.unknown,
    };
    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: StockSignalStrip(
        items: [
          for (final entry in criteria.entries)
            (
              signal: entry.key,
              count: matches.where((m) => _matches(m, entry.value)).length,
              selected: filter == entry.value,
              key: ValueKey('risk-${entry.value.name}'),
            ),
        ],
        onSelect: (signal) => setState(() {
          final next = criteria[signal]!;
          filter = filter == next ? MedicineFilter.all : next;
        }),
      ),
    );
  }

  void _showAttention() {
    if (widget.onAttention case final show?) {
      show();
    } else {
      context.go('/home?tab=pending');
    }
  }

  Widget _filterButton() => IconButton(
    tooltip: '筛选与排序',
    constraints: const BoxConstraints(minWidth: 48, minHeight: 48),
    onPressed: _showFilterSheet,
    icon: Badge(
      backgroundColor: AppSemanticColors.dangerLabel.resolveFrom(context),
      textColor: CupertinoColors.systemBackground.resolveFrom(context),
      isLabelVisible: _filterCount > 0,
      label: Text('$_filterCount'),
      child: Icon(
        CupertinoIcons.slider_horizontal_3,
        color: AppSemanticColors.cabinetLink.resolveFrom(context),
      ),
    ),
  );

  Future<void> _refresh() async {
    await _load();
  }

  @override
  Widget build(BuildContext context) {
    final isDark = MediaQuery.platformBrightnessOf(context) == Brightness.dark;
    final label = CupertinoColors.label.resolveFrom(context);
    final secondary = AppSemanticColors.cabinetSecondary.resolveFrom(context);
    final accent = AppSemanticColors.cabinetLink.resolveFrom(context);
    final scaled = MediaQuery.textScalerOf(context).scale(15);
    return Scaffold(
      backgroundColor: CupertinoColors.systemGroupedBackground.resolveFrom(
        context,
      ),
      appBar: AppBar(
        automaticallyImplyLeading: false,
        backgroundColor: CupertinoColors.systemGroupedBackground.resolveFrom(
          context,
        ),
        systemOverlayStyle:
            (isDark ? SystemUiOverlayStyle.light : SystemUiOverlayStyle.dark)
                .copyWith(statusBarColor: Colors.transparent),
        centerTitle: false,
        titleSpacing: 16,
        toolbarHeight: scaled > 21 ? 88 : 64,
        title: Row(
          children: [
            Semantics(
              header: true,
              container: true,
              child: Text(
                '药箱',
                style: AppType.largeTitle.copyWith(color: label),
              ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Align(
                alignment: Alignment.centerLeft,
                child: Semantics(
                  container: true,
                  child: CupertinoButton(
                    key: const Key('cabinet-family'),
                    minimumSize: const Size(48, 48),
                    padding: EdgeInsets.zero,
                    onPressed:
                        widget.onManageFamily ??
                        () => context.go('/home?tab=my&section=family'),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Flexible(
                          child: Text(
                            family?.name ?? '家庭药箱',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: AppType.callout.copyWith(color: secondary),
                          ),
                        ),
                        const SizedBox(width: 4),
                        Icon(
                          CupertinoIcons.chevron_down_circle_fill,
                          size: 16,
                          color: secondary,
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ],
        ),
        actions: [
          CupertinoButton(
            key: const Key('cabinet-add'),
            onPressed: _openEntry,
            minimumSize: const Size(48, 48),
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(
                  CupertinoIcons.plus_circle_fill,
                  color: CupertinoTheme.of(context).primaryColor,
                  size: 25,
                ),
                const SizedBox(width: 5),
                Text(
                  '录入',
                  style: AppType.body.copyWith(
                    fontWeight: FontWeight.w600,
                    color: accent,
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
      body: AnimatedBuilder(
        animation: widget.repository,
        builder: (context, _) {
          final matches = _matchedMedicines;
          final visible = matches.where((m) => _matches(m, filter)).toList();
          return RefreshIndicator(
            onRefresh: _refresh,
            child: ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 16),
              children: [
                if (widget.repository.isOffline)
                  _ConnectionBanner(
                    text: widget.repository.lastSyncedAt == null
                        ? '离线查看 · 显示本机缓存，修改不会自动上传'
                        : '离线查看 · 最近同步 ${_formatLastSync(widget.repository.lastSyncedAt!)} · 修改不会自动上传',
                  ),
                if (failure != null)
                  AppCard(
                    color: CupertinoColors.secondarySystemBackground
                        .resolveFrom(context),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        if (widget.repository.medicines.isNotEmpty)
                          const Text('暂时无法更新，正在显示上次读取的药箱。'),
                        Text(
                          friendlyApiError(failure!),
                          style: Theme.of(context).textTheme.bodyMedium,
                        ),
                        const SizedBox(height: 10),
                        SoftButton(label: '重新加载', onPressed: _refresh),
                      ],
                    ),
                  ),
                Row(
                  children: [
                    Expanded(
                      child: ConstrainedBox(
                        constraints: const BoxConstraints(minHeight: 48),
                        child: ValueListenableBuilder<TextEditingValue>(
                          valueListenable: searchController,
                          builder: (context, textValue, _) {
                            // D1：自带清除按钮的命中区仅 18dp。隐藏它，改用右侧
                            // 48x48 覆盖按钮承接同一图标位置（图标中心距输入框右缘
                            // 14dp）与清除行为；后缀原占的 23dp 由右内边距补回，
                            // 文字排版与原来一致。
                            final hasText = textValue.text.isNotEmpty;
                            final iconSize = MediaQuery.textScalerOf(context)
                                .scale(18);
                            return Stack(
                              children: [
                                CupertinoSearchTextField(
                                  backgroundColor: CupertinoColors
                                      .tertiarySystemFill
                                      .resolveFrom(context),
                                  borderRadius: BorderRadius.circular(13),
                                  controller: searchController,
                                  onChanged: (value) =>
                                      setState(() => keyword = value.trim()),
                                  placeholder: scaled > 21
                                      ? '药名或位置'
                                      : '搜索药名、成分或存放位置',
                                  placeholderStyle: AppType.body.copyWith(
                                    color: AppSemanticColors.cabinetSecondary
                                        .resolveFrom(context),
                                  ),
                                  style: AppType.body,
                                  padding: EdgeInsets.fromLTRB(
                                    8,
                                    14,
                                    hasText ? 13 + iconSize : 8,
                                    14,
                                  ),
                                  itemSize: 18,
                                  suffixMode: OverlayVisibilityMode.never,
                                ),
                                if (hasText)
                                  Positioned.fill(
                                    child: Align(
                                      alignment: Alignment.centerRight,
                                      child: SizedBox(
                                        width: 48,
                                        height: 48,
                                        child: CupertinoButton(
                                          key: const Key(
                                            'cabinet-search-clear',
                                          ),
                                          padding: EdgeInsets.zero,
                                          minimumSize: const Size(48, 48),
                                          alignment: Alignment.centerRight,
                                          onPressed: () {
                                            searchController.clear();
                                            setState(() => keyword = '');
                                          },
                                          child: Padding(
                                            padding: const EdgeInsets.only(
                                              right: 5,
                                            ),
                                            child: Icon(
                                              CupertinoIcons.xmark_circle_fill,
                                              semanticLabel: '清除搜索',
                                              size: iconSize,
                                              color: AppSemanticColors
                                                  .cabinetSecondary
                                                  .resolveFrom(context),
                                            ),
                                          ),
                                        ),
                                      ),
                                    ),
                                  ),
                              ],
                            );
                          },
                        ),
                      ),
                    ),
                    _filterButton(),
                  ],
                ),
                if (widget.repository.medicines.isNotEmpty) _risks(matches),
                if (widget.repository.medicines.isNotEmpty ||
                    _actionable.isNotEmpty)
                  Wrap(
                    alignment: WrapAlignment.spaceBetween,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    spacing: 8,
                    children: [
                      if (widget.repository.medicines.isNotEmpty)
                        Text(
                          _filterSummary.isEmpty
                              ? '共 ${widget.repository.medicines.length} 种 · $_sortLabel'
                              : '显示 ${visible.length} / ${widget.repository.medicines.length} 种 · $_sortLabel',
                          style: AppType.subhead.copyWith(color: secondary),
                        ),
                      if (keyword.isEmpty &&
                          _filterCount == 0 &&
                          _actionable.isNotEmpty)
                        Builder(
                          builder: (context) {
                            final count = _actionable
                                .map((item) => item['medicineId'])
                                .whereType<String>()
                                .where((id) => id.isNotEmpty)
                                .toSet()
                                .length;
                            final stocktake = _actionable.any(
                              (item) =>
                                  item['type'] == 'stocktake_due' &&
                                  item['medicineId'] == null,
                            );
                            final parts = <String>[
                              if (count > 0) '提醒事项 $count 种',
                              if (stocktake) '药箱盘点',
                            ];
                            if (parts.isEmpty) return const SizedBox.shrink();
                            return Semantics(
                              container: true,
                              child: CupertinoButton(
                                minimumSize: const Size(48, 48),
                                padding: EdgeInsets.zero,
                                onPressed: _showAttention,
                                child: Row(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    Flexible(
                                      child: Text(
                                        parts.join(' · '),
                                        style: AppType.subhead.copyWith(
                                          color: accent,
                                        ),
                                      ),
                                    ),
                                    const SizedBox(width: 3),
                                    Icon(
                                      CupertinoIcons.chevron_forward,
                                      color: accent,
                                      size: 13,
                                    ),
                                  ],
                                ),
                              ),
                            );
                          },
                        ),
                    ],
                  ),
                if (_filterSummary.isNotEmpty || _filterCount > 0)
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          _filterSummary.isEmpty ? '已调整排序' : _filterSummary,
                          style: AppType.subhead.copyWith(color: label),
                        ),
                      ),
                      Semantics(
                        container: true,
                        child: CupertinoButton(
                          key: const Key('cabinet-clear-filters'),
                          minimumSize: const Size(48, 48),
                          padding: const EdgeInsets.only(left: 12),
                          onPressed: _clearSearchAndFilters,
                          child: Text(
                            '清除',
                            semanticsLabel: '清除全部筛选',
                            style: AppType.body.copyWith(color: accent),
                          ),
                        ),
                      ),
                    ],
                  ),
                if (attentionUnavailable)
                  TextButton.icon(
                    onPressed: _refresh,
                    icon: const Icon(CupertinoIcons.refresh),
                    label: const Text('关注事项暂不可用，点击重试'),
                  ),
                const SizedBox(height: 8),
                if (widget.repository.medicines.isEmpty && loading)
                  const Center(child: CupertinoActivityIndicator())
                else if (widget.repository.medicines.isEmpty && failure != null)
                  const SizedBox.shrink()
                else if (widget.repository.medicines.isEmpty)
                  const _EmptyCabinet()
                else if (visible.isEmpty)
                  _NoSearchResults(onClear: _clearSearchAndFilters)
                else
                  Builder(
                    builder: (context) {
                      if (keyword.isNotEmpty || _filterCount > 0) {
                        return _MedicineSection(
                          title: null,
                          medicines: visible,
                          keyword: keyword,
                          filter: filter,
                          imageLoader: imageLoader,
                        );
                      }
                      final needsAttention = visible
                          .where(_needsAttention)
                          .toList();
                      final other = visible
                          .where((medicine) => !_needsAttention(medicine))
                          .toList();
                      return Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          if (needsAttention.isNotEmpty)
                            _MedicineSection(
                              title: '需要关注',
                              medicines: needsAttention,
                              imageLoader: imageLoader,
                            ),
                          if (needsAttention.isNotEmpty && other.isNotEmpty)
                            const SizedBox(height: 18),
                          if (other.isNotEmpty)
                            _MedicineSection(
                              title: '其他库存',
                              medicines: other,
                              imageLoader: imageLoader,
                            ),
                        ],
                      );
                    },
                  ),
              ],
            ),
          );
        },
      ),
    );
  }

  /// 筛选与排序：收进 iOS 弹层，把列表整行还给内容（不再平铺胶囊）。
  Future<void> _showFilterSheet() async {
    await showCupertinoModalPopup<void>(
      context: context,
      builder: (sheetContext) => StatefulBuilder(
        builder: (sheetContext, setSheetState) {
          void refresh(VoidCallback change) {
            change();
            setSheetState(() {});
            setState(() {});
          }

          Widget check(bool on) => on
              ? Icon(
                  CupertinoIcons.check_mark,
                  size: 18,
                  color: CupertinoTheme.of(sheetContext).primaryColor,
                )
              : const SizedBox.shrink();

          return DefaultTextStyle(
            style: CupertinoTheme.of(sheetContext).textTheme.textStyle,
            child: Container(
              constraints: BoxConstraints(
                maxHeight: MediaQuery.sizeOf(sheetContext).height * 0.78,
              ),
              decoration: BoxDecoration(
                color: CupertinoColors.systemGroupedBackground.resolveFrom(
                  sheetContext,
                ),
                borderRadius: const BorderRadius.vertical(
                  top: Radius.circular(20),
                ),
              ),
              child: SafeArea(
                top: false,
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Padding(
                      padding: const EdgeInsets.fromLTRB(16, 12, 8, 4),
                      child: Row(
                        children: [
                          const Expanded(
                            child: Text('筛选与排序', style: AppType.headline),
                          ),
                          CupertinoButton(
                            padding: EdgeInsets.zero,
                            minimumSize: const Size(48, 48),
                            onPressed: () => refresh(() {
                              filter = MedicineFilter.all;
                              selectedPurposes.clear();
                              selectedPopulations.clear();
                              sortOrder = 'expiry';
                            }),
                            child: Text(
                              '重置',
                              style: AppType.body.copyWith(
                                color: CupertinoTheme.of(sheetContext)
                                    .primaryColor,
                              ),
                            ),
                          ),
                          CupertinoButton(
                            padding: const EdgeInsets.symmetric(horizontal: 12),
                            minimumSize: const Size(48, 48),
                            onPressed: () => Navigator.of(sheetContext).pop(),
                            child: Text(
                              '完成',
                              style: AppType.headline.copyWith(
                                color: CupertinoTheme.of(sheetContext)
                                    .primaryColor,
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                    Flexible(
                      child: SingleChildScrollView(
                        padding: const EdgeInsets.only(bottom: 12),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            CupertinoListSection.insetGrouped(
                              header: const Text('状态'),
                              children: [
                                for (final entry in const [
                                  (MedicineFilter.all, '全部'),
                                  (MedicineFilter.expiry, '临期/过期'),
                                  (MedicineFilter.expired, '已过期'),
                                  (MedicineFilter.expiring, '临期'),
                                  (MedicineFilter.lowStock, '库存不足'),
                                  (MedicineFilter.missingInfo, '待补资料'),
                                  (MedicineFilter.unknown, '数量/日期未知'),
                                ])
                                  AppleListRow(
                                    title: Text(entry.$2, style: AppType.body),
                                    selected: filter == entry.$1,
                                    trailing: check(filter == entry.$1),
                                    onTap: () =>
                                        refresh(() => filter = entry.$1),
                                  ),
                                AppleListRow(
                                  title: Text('已归档药品', style: AppType.body),
                                  trailing: const CupertinoListTileChevron(),
                                  onTap: () {
                                    Navigator.of(sheetContext).pop();
                                    Navigator.of(context).push(
                                      CupertinoPageRoute<void>(
                                        builder: (_) => ArchivedMedicinesPage(
                                          workflow: widget.workflow,
                                        ),
                                      ),
                                    );
                                  },
                                ),
                              ],
                            ),
                            CupertinoListSection.insetGrouped(
                              header: const Text('用途'),
                              children: [
                                for (final entry in _purposeLabels.entries)
                                  AppleListRow(
                                    title: Text(
                                      entry.value,
                                      style: AppType.body,
                                    ),
                                    selected: selectedPurposes.contains(
                                      entry.key,
                                    ),
                                    trailing: check(
                                      selectedPurposes.contains(entry.key),
                                    ),
                                    onTap: () => refresh(() {
                                      if (selectedPurposes.contains(
                                        entry.key,
                                      )) {
                                        selectedPurposes.remove(entry.key);
                                      } else {
                                        selectedPurposes.add(entry.key);
                                      }
                                    }),
                                  ),
                              ],
                            ),
                            CupertinoListSection.insetGrouped(
                              header: const Text('人群'),
                              children: [
                                for (final entry in const [
                                  ('adult', '成人'),
                                  ('child', '儿童'),
                                ])
                                  AppleListRow(
                                    title: Text(entry.$2, style: AppType.body),
                                    selected: selectedPopulations.contains(
                                      entry.$1,
                                    ),
                                    trailing: check(
                                      selectedPopulations.contains(entry.$1),
                                    ),
                                    onTap: () => refresh(() {
                                      if (selectedPopulations.contains(
                                        entry.$1,
                                      )) {
                                        selectedPopulations.remove(entry.$1);
                                      } else {
                                        selectedPopulations.add(entry.$1);
                                      }
                                    }),
                                  ),
                              ],
                            ),
                            CupertinoListSection.insetGrouped(
                              header: const Text('排序'),
                              children: [
                                for (final entry in const [
                                  ('expiry', '到期优先'),
                                  ('recent', '最近录入'),
                                  ('name', '药名排序'),
                                ])
                                  AppleListRow(
                                    title: Text(entry.$2, style: AppType.body),
                                    selected: sortOrder == entry.$1,
                                    trailing: check(sortOrder == entry.$1),
                                    onTap: () =>
                                        refresh(() => sortOrder = entry.$1),
                                  ),
                              ],
                            ),
                          ],
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          );
        },
      ),
    );
  }
}

class _MedicineSection extends StatelessWidget {
  final String keyword;
  const _MedicineSection({
    this.keyword = "",
    this.filter = MedicineFilter.all,
    required this.title,
    required this.medicines,
    required this.imageLoader,
  });

  final MedicineFilter filter;
  final String? title;
  final List<MedicineRecord> medicines;
  final PrivateMedicineImageLoader imageLoader;

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      if (title != null)
        Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: Row(
            children: [
              Expanded(
                child: Text(
                  title!,
                  style: AppType.title3.copyWith(
                    fontWeight: FontWeight.w700,
                    color: CupertinoColors.label.resolveFrom(context),
                  ),
                ),
              ),
              Text(
                '${medicines.length} 项',
                style: AppType.subhead.copyWith(
                  color: AppSemanticColors.cabinetSecondary.resolveFrom(
                    context,
                  ),
                ),
              ),
            ],
          ),
        ),
      Container(
        decoration: BoxDecoration(
          color: CupertinoColors.secondarySystemGroupedBackground.resolveFrom(
            context,
          ),
          borderRadius: BorderRadius.circular(AppSpacing.cardRadius),
        ),
        clipBehavior: Clip.antiAlias,
        child: Column(
          children: [
            for (var i = 0; i < medicines.length; i++) ...[
              if (i > 0)
                Divider(
                  height: 0.5,
                  thickness: 0.5,
                  indent: 74,
                  color: CupertinoColors.separator.resolveFrom(context),
                ),
              _MedicineRow(
                key: ValueKey(medicines[i].id),
                medicine: medicines[i],
                imageLoader: imageLoader,
                keyword: keyword,
                filter: filter,
              ),
            ],
          ],
        ),
      ),
    ],
  );
}

class _MedicineRow extends StatefulWidget {
  const _MedicineRow({
    super.key,
    required this.medicine,
    required this.imageLoader,
    required this.keyword,
    required this.filter,
  });
  final MedicineFilter filter;
  final MedicineRecord medicine;
  final PrivateMedicineImageLoader imageLoader;
  final String keyword;
  @override
  State<_MedicineRow> createState() => _MedicineRowState();
}

class _MedicineRowState extends State<_MedicineRow> {
  bool expanded = false;
  @override
  Widget build(BuildContext context) {
    final medicine = widget.medicine;
    final locations = inventoryLocations(medicine);
    final local = _locationBatches(medicine, widget.keyword);
    final hit =
        local
            .where(
              (b) => switch (widget.filter) {
                MedicineFilter.expired => b.isExpired,
                MedicineFilter.expiring => isExpiringBatch(b),
                MedicineFilter.expiry => b.isExpired || isExpiringBatch(b),
                MedicineFilter.unknown =>
                  b.quantity == null ||
                      b.managementExpiryState.state == 'unknown' ||
                      (b.openedState == 'opened' && b.openedExpiryDate == null),
                MedicineFilter.lowStock => b.quantity == 0,
                _ => true,
              },
            )
            .firstOrNull ??
        local.firstOrNull;
    final matched = hit?.storageLocation?.trim();
    final scoped = matched == null
        ? medicine
        : medicine.copyWith(batches: locations[matched]);
    final batches = activeInventoryBatches(scoped);
    batches.sort(
      (a, b) => (batchInventoryExpiry(a)?.sortKey ?? 'z').compareTo(
        batchInventoryExpiry(b)?.sortKey ?? 'z',
      ),
    );
    final batch = batches.firstOrNull;
    final expiredElsewhere = matched == null
        ? null
        : locations.keys
              .where(
                (p) => p != matched && locations[p]!.any((b) => b.isExpired),
              )
              .firstOrNull;
    final place = matched ?? batch?.storageLocation?.trim() ?? '';
    final many = locations.length > 1;
    final count = locations.keys.where((key) => key.isNotEmpty).length;
    final quantity = matched != null
        ? inventoryQuantity(locations[matched]!)
        : inventoryQuantity(batches);
    final label = place.isEmpty ? '位置未填' : place;
    final secondary = AppSemanticColors.cabinetSecondary.resolveFrom(context);
    final primary = CupertinoColors.label.resolveFrom(context);
    final multiLabel = locations.containsKey('') ? '查看位置' : '共 $count 处';
    final grouped = <String>[
      if (locations.containsKey(place)) place,
      ...locations.keys.where((v) => v != place),
    ];
    final earliest = batch == null ? null : batchInventoryExpiry(batch)?.label;
    final scale = MediaQuery.textScalerOf(context).scale(15);
    final quantityLabel =
        '${matched != null && many
            ? "此处 "
            : many
            ? "共 "
            : ""}$quantity';
    final placeLabel = matched != null || !many
        ? label
        : [for (final key in locations.keys.take(2)) key.isEmpty ? '位置未填' : key]
                  .join(' / ') +
              (locations.length > 2 ? ' 等 ${locations.length} 处' : '');
    final dateLabel = many && matched == null && earliest != null
        ? '最早 $earliest · $label'
        : '最早 ${earliest ?? "待补充"}';
    final wide = scale <= 21 && quantityLabel.length <= 7;
    const arrowSize = 14.0;
    const arrowGap = 5.0;
    final lineHeight =
        MediaQuery.textScalerOf(context).scale(AppType.headline.fontSize!) *
        AppType.headline.height!;
    final value = Text(
      quantityLabel,
      textAlign: TextAlign.end,
      style: AppType.headline.copyWith(color: primary),
    );
    final action = CupertinoButton(
      key: ValueKey('places-${medicine.id}'),
      minimumSize: const Size(48, 48),
      padding: EdgeInsets.zero,
      onPressed: () => setState(() => expanded = !expanded),
      child: Semantics(
        expanded: expanded,
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Flexible(
              child: Text(
                multiLabel,
                style: AppType.callout.copyWith(
                  color: AppSemanticColors.cabinetLink.resolveFrom(context),
                ),
              ),
            ),
            const SizedBox(width: 3),
            Icon(
              expanded
                  ? CupertinoIcons.chevron_up
                  : CupertinoIcons.chevron_down,
              size: 13,
            ),
          ],
        ),
      ),
    );
    return Semantics(
      container: true,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 13),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (scale <= 21) ...[
                  Padding(
                    padding: const EdgeInsets.only(top: 2),
                    child: ClipRRect(
                      borderRadius: BorderRadius.circular(12),
                      child: PrivateMedicineImage(
                        loader: widget.imageLoader,
                        medicineId: medicine.id,
                        photoId: medicine.coverPhotoId,
                        width: 44,
                        height: 44,
                        fit: BoxFit.cover,
                        placeholderTint: switch (medicineAttention(scoped)) {
                          MedicineAttention.expired =>
                            AppSemanticColors.systemPink,
                          MedicineAttention.expiring =>
                            AppSemanticColors.systemOrange,
                          MedicineAttention.low ||
                          MedicineAttention.exhausted =>
                            AppSemanticColors.systemIndigo,
                          null => AppSemanticColors.systemBlue,
                        },
                      ),
                    ),
                  ),
                  const SizedBox(width: 12),
                ],
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      InkWell(
                        onTap: () => context.push('/medicine/${medicine.id}'),
                        child: ConstrainedBox(
                          constraints: const BoxConstraints(minHeight: 48),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Row(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Expanded(
                                    child: Text(
                                      medicine.name,
                                      style: AppType.headline.copyWith(
                                        color: primary,
                                      ),
                                    ),
                                  ),
                                  if (wide) ...[
                                    const SizedBox(width: 8),
                                    value,
                                  ],
                                  const SizedBox(width: arrowGap),
                                  SizedBox(
                                    height: lineHeight,
                                    child: Icon(
                                      CupertinoIcons.chevron_forward,
                                      size: arrowSize,
                                      color: CupertinoColors.tertiaryLabel
                                          .resolveFrom(context),
                                    ),
                                  ),
                                ],
                              ),
                              if (!wide)
                                Padding(
                                  padding: const EdgeInsetsDirectional.only(
                                    end: arrowGap + arrowSize,
                                  ),
                                  child: Align(
                                    alignment: AlignmentDirectional.centerEnd,
                                    child: value,
                                  ),
                                ),
                              if (medicine.specification?.trim().isNotEmpty ??
                                  false)
                                Padding(
                                  padding: const EdgeInsets.only(top: 2),
                                  child: Text(
                                    medicine.specificationDisplay,
                                    style: AppType.subhead.copyWith(
                                      color: secondary,
                                    ),
                                  ),
                                ),
                              if (batch != null && !many) ...[
                                const SizedBox(height: 4),
                                _PlaceName(placeLabel),
                              ],
                            ],
                          ),
                        ),
                      ),
                      if (many)
                        if (scale <= 21)
                          Row(
                            children: [
                              Expanded(child: _PlaceName(placeLabel)),
                              const SizedBox(width: 6),
                              action,
                            ],
                          )
                        else ...[
                          _PlaceName(placeLabel),
                          Align(alignment: Alignment.centerLeft, child: action),
                        ],
                      Padding(
                        padding: EdgeInsets.only(top: many ? 0 : 5),
                        child: Wrap(
                          alignment: WrapAlignment.start,
                          spacing: 8,
                          runSpacing: 3,
                          crossAxisAlignment: WrapCrossAlignment.center,
                          children: [
                            _MedicineStatus(medicine: scoped, batch: batch),
                            if (earliest != null)
                              Text(
                                dateLabel,
                                style: AppType.footnote.copyWith(
                                  color: secondary,
                                ),
                              ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
            if (expiredElsewhere != null)
              Text(
                '${expiredElsewhere.isEmpty ? "位置未填处" : expiredElsewhere}另有已过期批次',
                style: AppType.subhead.copyWith(
                  color: AppSemanticColors.dangerLabel.resolveFrom(context),
                ),
              ),
            if (many && expanded)
              for (final location in grouped)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 8),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Expanded(
                        child: Text(
                          location.isEmpty ? '位置未填' : location,
                          style: AppType.body.copyWith(color: primary),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        flex: 2,
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.end,
                          children: [
                            for (final b in locations[location]!) ...[
                              Text(
                                inventoryQuantity([b]),
                                textAlign: TextAlign.end,
                                style: AppType.body.copyWith(color: primary),
                              ),
                              Text(
                                [
                                  if (b.isExpired)
                                    '已过期'
                                  else if (isExpiringBatch(b))
                                    '临期',
                                  if (b.managementExpirySource == 'opened')
                                    '开封期',
                                  batchInventoryExpiry(b)?.label ?? '效期未知',
                                ].join(' · '),
                                textAlign: TextAlign.end,
                                style: AppType.subhead.copyWith(
                                  color: b.isExpired
                                      ? AppSemanticColors.dangerLabel
                                            .resolveFrom(context)
                                      : secondary,
                                ),
                              ),
                            ],
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
          ],
        ),
      ),
    );
  }
}

class _PlaceName extends StatelessWidget {
  const _PlaceName(this.place);
  final String place;

  @override
  Widget build(BuildContext context) => Row(
    crossAxisAlignment: CrossAxisAlignment.center,
    children: [
      Icon(
        CupertinoIcons.location_solid,
        size: 14,
        color: AppSemanticColors.cabinetSecondary.resolveFrom(context),
      ),
      const SizedBox(width: 4),
      Expanded(
        child: Text(
          place,
          style: AppType.callout.copyWith(
            color: CupertinoColors.label.resolveFrom(context),
          ),
        ),
      ),
    ],
  );
}

class _MedicineStatus extends StatelessWidget {
  const _MedicineStatus({required this.medicine, required this.batch});
  final MedicineRecord medicine;
  final BatchRecord? batch;

  @override
  Widget build(BuildContext context) {
    final state = batch?.managementExpiryState.state ?? 'unknown';
    final attention = medicineAttention(medicine);
    final inCabinet = activeInventoryBatches(medicine);
    final (label, color) = attention != null
        ? (
            medicineAttentionLabel(attention),
            attention == MedicineAttention.expired ||
                    attention == MedicineAttention.exhausted
                ? AppSemanticColors.dangerLabel.resolveFrom(context)
                : AppSemanticColors.warningLabel.resolveFrom(context),
          )
        : medicine.stockStatus == 'unknown'
        ? (
            inCabinet.any((batch) => batch.quantity == null)
                ? '数量未知'
                : medicine.lowStockThreshold == null && inCabinet.isNotEmpty
                ? '未设阈值'
                : '库存待核对',
            CupertinoColors.secondaryLabel.resolveFrom(context),
          )
        : state == 'unknown'
        ? (
            batch?.managementExpiryDate == null && batch?.expiryValue == null
                ? '日期待补充'
                : '效期待核对',
            CupertinoColors.secondaryLabel.resolveFrom(context),
          )
        : ('有效', AppSemanticColors.cabinetSecondary.resolveFrom(context));
    // A missing date must never read as an affirmative expiry status.
    return Text(
      label,
      style: AppType.footnote.copyWith(
        fontWeight: FontWeight.w600,
        color: attention == null
            ? AppSemanticColors.cabinetSecondary.resolveFrom(context)
            : color,
      ),
    );
  }
}

class _EmptyCabinet extends StatelessWidget {
  const _EmptyCabinet();

  @override
  Widget build(BuildContext context) => AppCard(
    child: Column(
      children: [
        Icon(
          CupertinoIcons.archivebox,
          size: 40,
          color: CupertinoColors.secondaryLabel.resolveFrom(context),
        ),
        const SizedBox(height: 10),
        Text('还没有记录药品', style: Theme.of(context).textTheme.titleSmall),
        const SizedBox(height: 6),
        const Text(
          '点右上角“录入”，拍药盒核对后保存，或只填药名。',
          textAlign: TextAlign.center,
        ),
      ],
    ),
  );
}

class _NoSearchResults extends StatelessWidget {
  const _NoSearchResults({required this.onClear});
  final VoidCallback onClear;
  @override
  Widget build(BuildContext context) => AppCard(
    child: Column(
      children: [
        const Text('没有匹配结果'),
        const SizedBox(height: 10),
        SoftButton(label: '清除搜索和筛选', onPressed: onClear),
      ],
    ),
  );
}

class _ConnectionBanner extends StatelessWidget {
  const _ConnectionBanner({required this.text});
  final String text;
  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: 10),
    child: AppCard(
      color: CupertinoColors.secondarySystemBackground.resolveFrom(context),
      padding: const EdgeInsets.all(12),
      child: Row(
        children: [
          const Icon(CupertinoIcons.wifi_slash),
          const SizedBox(width: 10),
          Expanded(child: Text(text)),
        ],
      ),
    ),
  );
}

String _formatLastSync(DateTime value) {
  final local = value.toLocal();
  final year = local.year.toString().padLeft(4, '0');
  final month = local.month.toString().padLeft(2, '0');
  final day = local.day.toString().padLeft(2, '0');
  final hour = local.hour.toString().padLeft(2, '0');
  final minute = local.minute.toString().padLeft(2, '0');
  return '$year-$month-$day $hour:$minute';
}
