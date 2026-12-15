import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { DialogButton } from '../../components/ui/Dialog';
import { Pill } from '../../components/ui/Pill';
import { confirmedText, driverNote, personMarks, shiftChangedText, shiftMembers } from '../../utils/attendance';
import { shortName, vehicleName } from '../../utils/tasks';
import { InfoRow } from './InfoRow';

/**
 * Смена и водитель — в карточке задания и в окне согласования отчёта (П-ЗД-39…43; правки заказчика 14.12, задачи 12,
 * 13, 16): строка «Смена» с людьми бригады, строка «Водитель», кнопка «Подтвердить». shift — useAttendanceConfirm,
 * block — блок выхода карточки задания. Стили s — экрана: infoRow, memberRow, confirmRow и строки карточки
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
 * водитель задания, warning — «Водитель не закреплён за этой машиной»
 */
export const DriverRow = ({ s, theme, value, warning, block, shift, border }) => {
  const driver = block?.driver;
  const waiting = !!shift.waiting?.driver;
  const selectable = !!driver && shift.can.driver && !shift.pending;
  const note = waiting ? { pill: null, text: 'Подтверждено' } : driverNote(driver);
  return (
    <InfoRow
      s={s}
      theme={theme}
      icon="person"
      color="#4E7A2B"
      check={selectable ? <Check s={s} theme={theme} on={shift.driverChecked} /> : null}
      onPress={selectable ? shift.toggleDriver : undefined}
      accessibilityRole={selectable ? 'checkbox' : undefined}
      accessibilityState={selectable ? { checked: shift.driverChecked } : undefined}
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

/** «Подтвердить» или неактивная «Подтвердить с 10:00»; подтверждать нечего или ждёт связи — ничего */
export const ConfirmRow = ({ s, shift, button = shift.button }) => (button ? (
  <View style={s.confirmRow}>
    <DialogButton title={button.title} variant="primary" onPress={shift.confirm} disabled={button.disabled} loading={shift.busy} />
  </View>
) : null);

/**
 * Разделы «Смена» и «Техника» окна согласования отчёта (задача 13): те же строки, что в карточке задания; кнопка — после
 * техники, без техники — после смены. button — своя кнопка окна (reportConfirmButton), vehicle — машина задания
 */
export const ReportShiftSections = ({ s, theme, block, shift, vehicle, button }) => (
  <>
    {block?.brigade ? (
      <>
        <Text style={s.sectionTitle}>Смена</Text>
        <View style={[s.card, s.cardNoGap]}>
          <ShiftRow s={s} theme={theme} value={block.brigade.name} block={block} shift={shift} />
          {!block.driver ? <ConfirmRow s={s} shift={shift} button={button} /> : null}
        </View>
      </>
    ) : null}
    {block?.driver ? (
      <>
        <Text style={s.sectionTitle}>Техника</Text>
        <View style={[s.card, s.cardNoGap]}>
          {vehicle ? <InfoRow s={s} theme={theme} icon="car" color="#4E7A2B" value={vehicleName(vehicle)} /> : null}
          <DriverRow s={s} theme={theme} border={!!vehicle} value={shortName(block.driver.name)} block={block} shift={shift} />
          <ConfirmRow s={s} shift={shift} button={button} />
        </View>
      </>
    ) : null}
  </>
);

const local = StyleSheet.create({
  // Шильдик — за ФИО, не помещается — на новой строке
  line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 4 },
  name: { flexShrink: 1 },
});
