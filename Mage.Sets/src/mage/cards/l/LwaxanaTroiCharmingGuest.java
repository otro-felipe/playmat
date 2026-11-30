package mage.cards.l;

import mage.MageInt;
import mage.MageObjectReference;
import mage.abilities.Ability;
import mage.abilities.common.SimpleActivatedAbility;
import mage.abilities.common.SkipUntapOptionalAbility;
import mage.abilities.costs.common.TapSourceCost;
import mage.abilities.costs.mana.GenericManaCost;
import mage.abilities.effects.OneShotEffect;
import mage.abilities.effects.ReplacementEffectImpl;
import mage.cards.CardImpl;
import mage.cards.CardSetInfo;
import mage.constants.CardType;
import mage.constants.Duration;
import mage.constants.Outcome;
import mage.constants.SubType;
import mage.constants.SuperType;
import mage.filter.StaticFilters;
import mage.game.Game;
import mage.game.events.GameEvent;
import mage.game.permanent.Permanent;
import mage.target.TargetPermanent;
import mage.util.CardUtil;

import java.util.UUID;

/**
 * @author Thoughtseize
 */
public final class LwaxanaTroiCharmingGuest extends CardImpl {

    public LwaxanaTroiCharmingGuest(UUID ownerId, CardSetInfo setInfo) {
        super(ownerId, setInfo, new CardType[]{CardType.CREATURE}, "{1}{R}");

        this.supertype.add(SuperType.LEGENDARY);
        this.subtype.add(SubType.BETAZOID);
        this.subtype.add(SubType.ADVISOR);
        this.power = new MageInt(2);
        this.toughness = new MageInt(2);

        // You may choose not to untap Lwaxana Troi during your untap step.
        this.addAbility(new SkipUntapOptionalAbility());

        // {2}, {T}: Choose another target creature you control. For as long as Lwaxana Troi remains tapped, if a triggered ability of that creature triggers, that ability triggers an additional time.
        Ability ability = new SimpleActivatedAbility(new LwaxanaTroiCharmingGuestEffect(), new GenericManaCost(2));
        ability.addCost(new TapSourceCost());
        ability.addTarget(new TargetPermanent(StaticFilters.FILTER_ANOTHER_TARGET_CREATURE_YOU_CONTROL));
        this.addAbility(ability);
    }

    private LwaxanaTroiCharmingGuest(final LwaxanaTroiCharmingGuest card) {
        super(card);
    }

    @Override
    public LwaxanaTroiCharmingGuest copy() {
        return new LwaxanaTroiCharmingGuest(this);
    }
}

class LwaxanaTroiCharmingGuestEffect extends OneShotEffect {

    LwaxanaTroiCharmingGuestEffect() {
        super(Outcome.Benefit);
        staticText = "choose another target creature you control. For as long as {this} remains tapped, "
                + "if a triggered ability of that creature triggers, that ability triggers an additional time";
    }

    private LwaxanaTroiCharmingGuestEffect(final LwaxanaTroiCharmingGuestEffect effect) {
        super(effect);
    }

    @Override
    public LwaxanaTroiCharmingGuestEffect copy() {
        return new LwaxanaTroiCharmingGuestEffect(this);
    }

    @Override
    public boolean apply(Game game, Ability source) {
        Permanent lwaxana = source.getSourcePermanentIfItStillExists(game);
        Permanent creature = game.getPermanent(getTargetPointer().getFirst(game, source));
        if (lwaxana == null || creature == null || !lwaxana.isTapped()) {
            return false;
        }
        game.addEffect(new LwaxanaTroiTriggerEffect(
                new MageObjectReference(lwaxana, game), new MageObjectReference(creature, game)
        ), source);
        return true;
    }
}

class LwaxanaTroiTriggerEffect extends ReplacementEffectImpl {

    private final MageObjectReference lwaxana;
    private final MageObjectReference creature;

    LwaxanaTroiTriggerEffect(MageObjectReference lwaxana, MageObjectReference creature) {
        super(Duration.Custom, Outcome.Benefit);
        this.lwaxana = lwaxana;
        this.creature = creature;
    }

    private LwaxanaTroiTriggerEffect(final LwaxanaTroiTriggerEffect effect) {
        super(effect);
        this.lwaxana = effect.lwaxana;
        this.creature = effect.creature;
    }

    @Override
    public LwaxanaTroiTriggerEffect copy() {
        return new LwaxanaTroiTriggerEffect(this);
    }

    @Override
    public boolean isInactive(Ability source, Game game) {
        Permanent permanent = lwaxana.getPermanent(game);
        if (permanent == null || !permanent.isTapped()) {
            discard();
            return true;
        }
        return false;
    }

    @Override
    public boolean checksEventType(GameEvent event, Game game) {
        return event.getType() == GameEvent.EventType.NUMBER_OF_TRIGGERS;
    }

    @Override
    public boolean applies(GameEvent event, Ability source, Game game) {
        Permanent permanent = game.getPermanentOrLKIBattlefield(event.getSourceId());
        return permanent != null && creature.refersTo(permanent, game);
    }

    @Override
    public boolean replaceEvent(GameEvent event, Ability source, Game game) {
        event.setAmount(CardUtil.overflowInc(event.getAmount(), 1));
        return false;
    }
}
