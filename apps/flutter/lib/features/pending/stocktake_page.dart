import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/theme/app_colors.dart';
import '../../core/widgets/app_surfaces.dart';
import '../../core/widgets/apple_screen.dart';
import '../../data/api_client.dart';
import '../../data/api_medicine_repository.dart';
import '../../data/api_workflow_repository.dart';
import '../../models/medicine_models.dart';

class StocktakePage extends StatefulWidget {
  const StocktakePage({
    super.key,
    required this.repository,
    required this.workflow,
    required this.stocktakeId,
  });
  final ApiMedicineRepository repository;
  final ApiWorkflowRepository workflow;
  final String stocktakeId;
  @override
  State<StocktakePage> createState() => _StocktakePageState();
}

class _StocktakePageState extends State<StocktakePage> {
  final Map<String, _StocktakeLineState> lines = {};
  bool get allSaved =>
      lines.isNotEmpty && lines.values.every((line) => line.saved);
  bool loading = true;
  bool submitting = false;
  String? error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      loading = true;
      error = null;
    });
    try {
      final result = await widget.repository.listMedicines();
      if (!mounted) return;
      final session = await widget.workflow.currentStocktake();
      if (!mounted) return;
      if (session == null ||
          session['id'] != widget.stocktakeId ||
          session['status'] != 'open') {
        setState(() {
          error = '本次盘点已结束或切换，请返回关注页重新打开。';
          loading = false;
        });
        return;
      }
      final items = (session['items'] as List).cast<Map<String, dynamic>>();
      _applySnapshot(result, {
        for (final row in items) row['batchId'] as String: row,
      });
      setState(() => loading = false);
    } catch (exception) {
      if (mounted) {
        setState(() {
          loading = false;
          error = friendlyApiError(exception);
        });
      }
    }
  }

  // 以本次盘点快照为准。新入库的批次不参与，已保存的行只读。
  void _applySnapshot(
    List<MedicineRecord> result,
    Map<String, Map<String, dynamic>> snapshot,
  ) {
    final next = <String, _StocktakeLineState>{};
    for (final medicine in result) {
      for (final batch in medicine.batches) {
        final row = snapshot[batch.id];
        if (row == null ||
            row['medicineId'] != medicine.id ||
            row['result'] == 'not_found') {
          continue;
        }
        final saved = row['result'] == 'saved';
        if (!saved && batch.dispositionStatus == 'handled') continue;
        final previous = lines[batch.id];
        final line =
            previous ??
            _StocktakeLineState(
              medicine: medicine,
              batch: batch,
              outcome: 'deferred',
              quantityController: TextEditingController(
                text: batch.quantity == null
                    ? ''
                    : quantityText(batch.quantity),
              ),
            );
        final changed =
            (previous?.batch.version ?? row['version']) != batch.version;
        line
          ..medicine = medicine
          ..batch = saved
              ? batch.copyWith(
                  quantity: (row['quantity'] as num?)?.toDouble(),
                  clearQuantity: row['quantity'] == null,
                )
              : batch
          ..saved = saved
          ..serverChanged = !saved && (changed || row['result'] == 'conflict');
        next[batch.id] = line;
      }
    }
    // 服务端已删除的行不再参与本次盘点。
    for (final entry in lines.entries) {
      if (!next.containsKey(entry.key)) {
        entry.value.quantityController.dispose();
      }
    }
    lines
      ..clear()
      ..addAll(next);
  }

  Future<void> _submit() async {
    if (submitting || loading || error != null) return;
    final payload = <Map<String, Object?>>[];
    for (final line in lines.values) {
      // 仅提交仍需核对的批次。
      if (line.saved) continue;
      if (line.serverChanged) {
        _showError('“${line.medicine.name}”的批次已被家人修改，请核对最新数量后再保存。');
        return;
      }
      // R08：按批次单位解析——毫升允许小数，计件单位只接受非负整数；未知留空。
      final double? quantity;
      if (line.outcome == 'adjusted') {
        quantity = parseQuantityByUnit(
          line.quantityController.text,
          line.batch.unit,
        );
        if (quantity == null) {
          _showError(
            '“${line.medicine.name}”${quantityInputError(line.batch.unit)}',
          );
          return;
        }
      } else if (line.outcome == 'empty') {
        quantity = 0.0;
      } else {
        quantity = null;
      }
      payload.add({
        'batchId': line.batch.id,
        'version': line.batch.version,
        'outcome': line.outcome,
        'quantity': ?quantity,
      });
    }
    if (payload.isEmpty) {
      _showError('没有需要提交的盘点项。');
      return;
    }
    setState(() => submitting = true);
    try {
      await widget.workflow.submitStocktakeItems(widget.stocktakeId, payload);
      if (!mounted) return;
      await _load();
      if (!mounted || error != null) return;
      final conflicts = lines.values.where((line) => line.serverChanged).length;
      _showError(conflicts == 0 ? '已同步盘点结果。' : '$conflicts 项已变更，请重新核对。');
    } catch (exception) {
      if (mounted) _showError(friendlyApiError(exception));
    } finally {
      if (mounted) setState(() => submitting = false);
    }
  }

  Future<void> _complete() async {
    if (submitting || loading || error != null) return;
    if (!allSaved) {
      _showError('请先保存盘点结果，并处理并发冲突。');
      return;
    }
    setState(() => submitting = true);
    try {
      await widget.workflow.completeStocktake(widget.stocktakeId);
      await widget.repository.listMedicines();
      if (mounted) context.pop();
    } catch (exception) {
      if (mounted) _showError(friendlyApiError(exception));
    } finally {
      if (mounted) setState(() => submitting = false);
    }
  }

  void _showError(String text) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
  }

  @override
  void dispose() {
    for (final line in lines.values) {
      line.quantityController.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: appleAppBar('批次盘点'),
    bottomNavigationBar: SafeArea(
      minimum: const EdgeInsets.fromLTRB(16, 8, 18, 10),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (!loading && error == null && lines.isNotEmpty)
            PrimaryButton(
              label: allSaved
                  ? '完成本次盘点'
                  : submitting
                  ? '正在保存…'
                  : '保存盘点结果',
              icon: allSaved ? Icons.check : Icons.save_outlined,
              onPressed: submitting
                  ? null
                  : allSaved
                  ? _complete
                  : _submit,
            ),
        ],
      ),
    ),
    body: AppPage(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
      child: loading
          ? const Center(child: CircularProgressIndicator())
          : error != null
          ? Column(
              children: [
                Text(error!),
                const SizedBox(height: 10),
                SoftButton(label: '重试', onPressed: _load),
              ],
            )
          : ListView(
              children: [
                if (lines.isNotEmpty) _progress(),
                const AppCard(
                  child: Text(
                    '已用完会把余量记为 0。已处理会保留原数量，不再计入库存。\n暂不核对会保留原余量，未知仍为未知。',
                  ),
                ),
                const SizedBox(height: 10),
                if (lines.isEmpty)
                  const AppCard(child: Text('当前没有可盘点的库存批次。'))
                else
                  for (final line in lines.values) ...[
                    _lineCard(line),
                    const SizedBox(height: 10),
                  ],
              ],
            ),
    ),
  );

  Widget _progress() {
    final saved = lines.values.where((line) => line.saved).length;
    final progress = saved / lines.length;
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: AppCard(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              '已保存 $saved / ${lines.length} 批',
              style: Theme.of(context).textTheme.titleMedium,
            ),
            const SizedBox(height: 10),
            LinearProgressIndicator(
              key: const Key('stocktake-saved-progress'),
              value: progress,
              semanticsLabel: '已保存的盘点批次',
              color: AppSemanticColors.systemBlue,
              minHeight: 7,
              borderRadius: BorderRadius.circular(6),
              backgroundColor: Theme.of(context).scaffoldBackgroundColor,
            ),
          ],
        ),
      ),
    );
  }

  Widget _lineCard(_StocktakeLineState line) {
    return AppCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  line.medicine.name,
                  style: Theme.of(context).textTheme.titleSmall,
                ),
              ),
              if (line.saved)
                Text('已保存', style: Theme.of(context).textTheme.labelLarge),
            ],
          ),
          Text(
            '${line.batch.storageLocation ?? '位置未填'} · ${line.batch.quantityDisplay} · 批号 ${line.batch.lotNumber ?? '未记录'}',
          ),
          if (!line.saved) ...[
            const SizedBox(height: 8),
            DropdownButtonFormField<String>(
              key: ValueKey(line.batch.id),
              initialValue: line.outcome,
              decoration: const InputDecoration(labelText: '本次盘点'),
              items: const [
                DropdownMenuItem(value: 'unchanged', child: Text('数量无变化')),
                DropdownMenuItem(value: 'adjusted', child: Text('修改余量')),
                DropdownMenuItem(value: 'empty', child: Text('已用完（设为 0）')),
                DropdownMenuItem(value: 'handled', child: Text('已处理')),
                DropdownMenuItem(value: 'deferred', child: Text('暂不核对')),
              ],
              onChanged: (value) =>
                  setState(() => line.outcome = value ?? 'deferred'),
            ),
            const SizedBox(height: 8),
            Text(
              line.outcome == 'deferred'
                  ? '本批次暂不核对，原记录不会变化。'
                  : line.outcome == 'unchanged'
                  ? '已核对实物，余量与原记录一致。'
                  : line.outcome == 'adjusted'
                  ? '保存后更新为填写的实际余量。'
                  : line.outcome == 'handled'
                  ? '保留原数量，不再计入库存。'
                  : '保存后该批次余量记为 0。',
              style: TextStyle(
                color: AppSemanticColors.cabinetSecondary.resolveFrom(context),
              ),
            ),
            if (line.outcome == 'adjusted') ...[
              const SizedBox(height: 8),
              TextField(
                controller: line.quantityController,
                keyboardType: const TextInputType.numberWithOptions(
                  decimal: true,
                ),
                decoration: InputDecoration(
                  labelText: '实际余量（${unitLabel(line.batch.unit)}）',
                ),
              ),
            ],
            if (line.serverChanged)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      '家人已修改该批次：已载入最新版本，请重新核对后再保存。',
                      style: TextStyle(
                        color: AppSemanticColors.dangerLabel.resolveFrom(
                          context,
                        ),
                      ),
                    ),
                    const SizedBox(height: 6),
                    // R09：显式接受已载入的最新版本并解除该行阻塞，保留用户已填数量。
                    SoftButton(
                      label: '按最新数据重新核对',
                      onPressed: () =>
                          setState(() => line.serverChanged = false),
                    ),
                  ],
                ),
              ),
          ],
        ],
      ),
    );
  }
}

class _StocktakeLineState {
  _StocktakeLineState({
    required this.medicine,
    required this.batch,
    required this.outcome,
    required this.quantityController,
  });

  /// 药品与批次快照必须可替换：刷新后要按服务端最新版本重新提交（A06）。
  MedicineRecord medicine;
  BatchRecord batch;
  final TextEditingController quantityController;
  String outcome;

  /// 已成功保存：重试时不再重复提交这一项。
  bool saved = false;

  /// 刷新后发现服务端版本已变化：提示用户重新核对，而不是继续提交旧版本。
  bool serverChanged = false;
}
