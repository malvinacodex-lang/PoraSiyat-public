import { useId, useLayoutEffect, useRef, useState } from "react";

const rowHeight = 44;
const pad = (value: number) => String(value).padStart(2, "0");

function TimeColumn({
	label,
	size,
	initial,
	value,
	change,
}: {
	label: string;
	size: number;
	initial: number;
	value: number;
	change: (value: number) => void;
}) {
	const heading = useId();
	const wheel = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		if (wheel.current) wheel.current.scrollTop = initial * rowHeight;
	}, [initial]);
	function select(next: number) {
		change(next);
		if (wheel.current) wheel.current.scrollTop = next * rowHeight;
	}
	return (
		<div className="time-column">
			<div id={heading}>{label}</div>
			<div
				className="time-wheel"
				role="listbox"
				aria-labelledby={heading}
				aria-activedescendant={`${heading}-${value}`}
				tabIndex={0}
				ref={wheel}
				onScroll={(e) =>
					change(
						Math.min(
							size - 1,
							Math.max(0, Math.round(e.currentTarget.scrollTop / rowHeight)),
						),
					)
				}
				onKeyDown={(e) => {
					const next = {
						ArrowUp: value - 1,
						ArrowDown: value + 1,
						Home: 0,
						End: size - 1,
					}[e.key];
					if (next === undefined) return;
					e.preventDefault();
					select(Math.min(size - 1, Math.max(0, next)));
				}}
			>
				{Array.from({ length: size }, (_, i) => pad(i)).map((option) => (
					<button
						key={option}
						id={`${heading}-${Number(option)}`}
						type="button"
						role="option"
						aria-selected={Number(option) === value}
						tabIndex={-1}
						onClick={() => select(Number(option))}
					>
						{option}
					</button>
				))}
			</div>
		</div>
	);
}

function TimePanel({
	hour,
	minute,
	zone,
	done,
}: {
	hour: string;
	minute: string;
	zone: string;
	done: (hour: string, minute: string) => void;
}) {
	const [hours, setHours] = useState(hour ? Number(hour) : 0);
	const [minutes, setMinutes] = useState(minute ? Number(minute) : 0);
	return (
		<div className="time-panel">
			<strong>Выбери время</strong>
			<div className="time-columns">
				<TimeColumn
					label="Часы"
					size={24}
					initial={Number(hour)}
					value={hours}
					change={setHours}
				/>
				<TimeColumn
					label="Минуты"
					size={60}
					initial={Number(minute)}
					value={minutes}
					change={setMinutes}
				/>
			</div>
			<small>{zone}</small>
			<button
				className="primary"
				type="button"
				onClick={() => done(pad(hours), pad(minutes))}
			>
				Готово
			</button>
		</div>
	);
}

export function TimePicker({
	hour,
	minute,
	zone,
	change,
}: {
	hour: string;
	minute: string;
	zone: string;
	change: (hour: string, minute: string) => void;
}) {
	const [open, setOpen] = useState(false);
	const trigger = useRef<HTMLButtonElement>(null);
	return (
		<div className="time-picker">
			<button
				ref={trigger}
				className="form-choice"
				type="button"
				aria-expanded={open}
				onClick={() => setOpen(!open)}
			>
				{hour && minute ? `${hour}:${minute}` : "Выбери время"}
			</button>
			{open && (
				<TimePanel
					hour={hour}
					minute={minute}
					zone={zone}
					done={(hours, minutes) => {
						change(hours, minutes);
						setOpen(false);
						trigger.current?.focus();
					}}
				/>
			)}
		</div>
	);
}
