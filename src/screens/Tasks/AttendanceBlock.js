import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { DialogButton } from '../../components/ui/Dialog';
import { Pill } from '../../components/ui/Pill';
import { blockDrivers, confirmedText, driverNote, personMarks, shiftChangedText, shiftMembers, vehicleRows } from '../../utils/attendance';
import { shortName } from '../../utils/tasks';
import { InfoRow } from './InfoRow';

/**
 * Смена и техника — в карточке задания и в окне согласования отчёта (П-ЗД-39…43; правки заказчика 14.12, задачи 12,
 * 13, 15, 16): строка «Смена» с людьми бригады, на каждую машину строки «Техника» и «Водитель», кнопка «Подтвердить».
 * shift — useAttendanceConfirm, block — блок выхода карточки задания. Стили s — экрана: infoRow, memberRow, confirmRow
 * и строки карточки
 */

/** Флажок подтверждения — в колонке значков */
const Check = ({ s, theme, on }) => (
  <View style={s.rowIcon}>
    <Ionicons name={on ? 'checkbox' : 'square-outline'} size={22} color={on ? theme.accent : theme.textMuted} />
  </View>
);

const Waiting = ({ theme }) => <Ionicons name="cloud-offline-outline" size={18} color={theme.textSecondary} />;

/**
 * Строка «Смена»: «Подтвердил <ФИО>» после подтверждения (ждёт связи — «Подтверждено» и облако), «Изменено»; под ней
 * люди бригады. Без блока выхода — только строка
 */
export const ShiftRow = ({ s, theme, label, value, lines = [], block, shift }) => {
  const brigade = block?.brigade;
  const waiting = !!shift.waiting?.brigade;
  return (
    <>
      <InfoRow
        s={s}
        theme={theme}
        Icon={MaterialCommunityIcons}
        icon="account-hard-hat"
        color="#1F7FA8"
        label={label}
        value={value}
        pill={waiting ? null : confirmedText(brigade)}
        lines={[...lines, shiftChangedText(brigade), waiting ? 'Подтверждено' : null]}
        right={waiting ? <Waiting theme={theme} /> : null}
      />
      {brigade ? <ShiftMembers s={s} theme={theme} block={block} shift={shift} /> : null}
    </>
  );
};

/**
 * Люди смены: зелёные — отметились, серые — нет или выход не подтверждён (с шильдиком); «Заявил смену» у заявившего.
 * Подтверждающий снимает флажки у видимого состава, добавить нельзя
 */
const ShiftMembers = ({ s, theme, block, shift }) => {
  const members = shiftMembers(block);
  const selecting = shift.can.brigade && !shift.pending;
  if (!members.length) {
    return (
      <View style={s.memberRow}>
        <View style={s.rowIcon} />
        <Text style={[s.rowTitle, s.muted]}>Нет состава</Text>
      </View>
    );
  }
  return members.map((member) => {
    const selectable = selecting && member.checkable;
    const on = selectable && shift.checked.includes(member.id);
    return (
      <Pressable
        key={member.id}
        style={s.memberRow}
        onPress={selectable ? () => shift.toggle(member.id) : undefined}
        disabled={!selectable}
        accessibilityRole={selectable ? 'checkbox' : undefined}
        accessibilityState={selectable ? { checked: on } : undefined}
      >
        {selectable ? <Check s={s} theme={theme} on={on} /> : <View style={s.rowIcon} />}
        <View style={s.rowBody}>
          <View style={local.line}>
            <Text style={[s.rowTitle, local.name, { color: member.marked ? theme.success : theme.textMuted }]}>{shortName(member.name)}</Text>
            {member.pills.map((title) => <Pill key={title} title={title} />)}
          </View>
          {member.marks.length ? <Text style={s.rowSub}>{member.marks.join(', ')}</Text> : null}
        </View>
      </Pressable>
    );
  });
};

/**
 * Строка «Водитель»: «Подтвердил <ФИО>» шильдиком, «Изменено: …» или статус; у подтверждающего — флажок. value —
 * водитель машины, warning — «Водитель не закреплён за этой машиной», driver — его запись в блоке выхода
 */
const DriverRow = ({ s, theme, value, warning, driver, shift, border }) => {
  const waiting = !!driver && !!shift.waiting?.drivers.includes(driver.id);
  const selectable = !!driver && shift.can.drivers.includes(driver.id) && !shift.pending;
  const on = selectable && shift.checkedDrivers.includes(driver.id);
  const note = waiting ? { pill: null, text: 'Подтверждено' } : driverNote(driver);
  return (
    <InfoRow
      s={s}
      theme={theme}
      icon="person"
      color="#4E7A2B"
      check={selectable ? <Check s={s} theme={theme} on={on} /> : null}
      onPress={selectable ? () => shift.toggleDriver(driver.id) : undefined}
      accessibilityRole={selectable ? 'checkbox' : undefined}
      accessibilityState={selectable ? { checked: on } : undefined}
      label="Водитель"
      value={value}
      pill={note.pill}
      lines={[note.text, personMarks(driver).join(', ')]}
      warning={warning}
      right={waiting ? <Waiting theme={theme} /> : null}
      border={border}
    />
  );
};

/**
 * Техника задания (задача 15): на каждую машину «Техника» и «Водитель» (vehicleRows), водитель блока без машины — одной
 * строкой «Водитель». vehicles — taskVehicles той же карточки, что и block. В разделе окна отчёта (inCard) — строки через
 * разделитель, без подписи «Техника»: она в заголовке раздела
 */
export const VehicleRows = ({ s, theme, vehicles, block, shift, inCard }) => vehicleRows(vehicles, blockDrivers(block)).map((row, index) => (
  <React.Fragment key={row.key}>
    {row.title ? (
      <InfoRow s={s} theme={theme} icon="car" color="#4E7A2B" label={inCard ? null : 'Техника'} value={row.title} border={inCard && index > 0} />
    ) : null}
    <DriverRow
      s={s}
      theme={theme}
      value={row.value}
      warning={row.warning}
      driver={row.driver}
      shift={shift}
      border={inCard && (index > 0 || !!row.title)}
    />
  </React.Fragment>
));

/** «Подтвердить» или неактивная «Подтвердить с 10:00»; подтверждать нечего или ждёт связи — ничего */
export const ConfirmRow = ({ s, shift, button = shift.button }) => (button ? (
  <View style={s.confirmRow}>
    <DialogButton title={button.title} variant="primary" onPress={shift.confirm} disabled={button.disabled} loading={shift.busy} />
  </View>
) : null);

/**
 * Разделы «Смена» и «Техника» окна согласования отчёта (задачи 13, 15): те же строки, что в карточке задания; кнопка —
 * после техники, без техники — после смены. button — своя кнопка окна (reportConfirmButton), vehicles — машины
 * задания (reportVehicles)
 */
export const ReportShiftSections = ({ s, theme, block, shift, vehicles, button }) => {
  // Есть строки техники: машины задания или водители блока
  const hasVehicles = vehicles.length > 0 || blockDrivers(block).length > 0;
  return (
    <>
      {block?.brigade ? (
        <>
          <Text style={s.sectionTitle}>Смена</Text>
          <View style={[s.card, s.cardNoGap]}>
            <ShiftRow s={s} theme={theme} value={block.brigade.name} block={block} shift={shift} />
            {!hasVehicles ? <ConfirmRow s={s} shift={shift} button={button} /> : null}
          </View>
        </>
      ) : null}
      {hasVehicles ? (
        <>
          <Text style={s.sectionTitle}>Техника</Text>
          <View style={[s.card, s.cardNoGap]}>
            <VehicleRows s={s} theme={theme} vehicles={vehicles} block={block} shift={shift} inCard />
            <ConfirmRow s={s} shift={shift} button={button} />
          </View>
        </>
      ) : null}
    </>
  );
};

const local = StyleSheet.create({
  // Шильдик — за ФИО, не помещается — на новой строке
  line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 4 },
  name: { flexShrink: 1 },
});
