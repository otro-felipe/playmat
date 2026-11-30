package mage.cards.t;

import mage.abilities.Ability;
import mage.abilities.DelayedTriggeredAbility;
import mage.abilities.common.SagaAbility;
import mage.abilities.dynamicvalue.common.GreatestAmongPermanentsValue;
import mage.abilities.dynamicvalue.common.SavedDamageValue;
import mage.abilities.effects.OneShotEffect;
import mage.abilities.effects.common.CreateTokenEffect;
import mage.abilities.effects.common.DrawCardSourceControllerEffect;
import mage.abilities.effects.common.GainLifeEffect;
import mage.abilities.effects.common.ReturnFromGraveyardToBattlefieldTargetEffect;
import mage.cards.CardImpl;
import mage.cards.CardSetInfo;
import mage.constants.CardType;
import mage.constants.Duration;
import mage.constants.Outcome;
import mage.constants.SagaChapter;
import mage.constants.SubType;
import mage.filter.FilterCard;
import mage.filter.common.FilterCreatureCard;
import mage.filter.predicate.Predicates;
import mage.MageObjectReference;
import mage.game.Game;
import mage.game.events.DamagedPlayerEvent;
import mage.game.events.GameEvent;
import mage.game.permanent.Permanent;
import mage.game.permanent.token.TreasureToken;
import mage.target.common.TargetCardInYourGraveyard;
import mage.target.common.TargetCreaturePermanent;
import mage.ObjectColor;
import mage.filter.predicate.mageobject.ColorPredicate;

import java.util.UUID;

/**
 * @author Thoughtseize
 */
public final class TheInnerLight extends CardImpl {

    private static final FilterCard filter = new FilterCreatureCard("green or white creature card from your graveyard");

    static {
        filter.add(Predicates.or(new ColorPredicate(ObjectColor.GREEN), new ColorPredicate(ObjectColor.WHITE)));
    }

    public TheInnerLight(UUID ownerId, CardSetInfo setInfo) {
        super(ownerId, setInfo, new CardType[]{CardType.ENCHANTMENT}, "{3}{G}{W}");

        this.subtype.add(SubType.SAGA);

        // (As this Saga enters and after your draw step, add a lore counter. Sacrifice after III.)
        SagaAbility sagaAbility = new SagaAbility(this);

        // I -- Return target green or white creature card from your graveyard to the battlefield.
        sagaAbility.addChapterEffect(this, SagaChapter.CHAPTER_I, SagaChapter.CHAPTER_I,
                new ReturnFromGraveyardToBattlefieldTargetEffect(), new TargetCardInYourGraveyard(filter));

        // II -- Choose target creature. Whenever it deals combat damage to a player this turn, you draw that many cards.
        sagaAbility.addChapterEffect(this, SagaChapter.CHAPTER_II, SagaChapter.CHAPTER_II,
                new TheInnerLightEffect(), new TargetCreaturePermanent());

        // III -- You gain life equal to the greatest power among creatures you control. Create a Treasure token.
        sagaAbility.addChapterEffect(this, SagaChapter.CHAPTER_III,
                new GainLifeEffect(GreatestAmongPermanentsValue.POWER_CONTROLLED_CREATURES)
                        .setText("you gain life equal to the greatest power among creatures you control"),
                new CreateTokenEffect(new TreasureToken()));

        this.addAbility(sagaAbility);
    }

    private TheInnerLight(final TheInnerLight card) {
        super(card);
    }

    @Override
    public TheInnerLight copy() {
        return new TheInnerLight(this);
    }
}

class TheInnerLightEffect extends OneShotEffect {

    TheInnerLightEffect() {
        super(Outcome.DrawCard);
        staticText = "choose target creature. Whenever it deals combat damage to a player this turn, you draw that many cards";
    }

    private TheInnerLightEffect(final TheInnerLightEffect effect) {
        super(effect);
    }

    @Override
    public TheInnerLightEffect copy() {
        return new TheInnerLightEffect(this);
    }

    @Override
    public boolean apply(Game game, Ability source) {
        Permanent permanent = game.getPermanent(getTargetPointer().getFirst(game, source));
        if (permanent == null) {
            return false;
        }
        game.addDelayedTriggeredAbility(new TheInnerLightDelayedTriggeredAbility(new MageObjectReference(permanent, game)), source);
        return true;
    }
}

class TheInnerLightDelayedTriggeredAbility extends DelayedTriggeredAbility {

    private final MageObjectReference mor;

    TheInnerLightDelayedTriggeredAbility(MageObjectReference mor) {
        super(new DrawCardSourceControllerEffect(SavedDamageValue.MANY), Duration.EndOfTurn, false, false);
        this.mor = mor;
        setTriggerPhrase("Whenever it deals combat damage to a player this turn, ");
    }

    private TheInnerLightDelayedTriggeredAbility(final TheInnerLightDelayedTriggeredAbility ability) {
        super(ability);
        this.mor = ability.mor;
    }

    @Override
    public TheInnerLightDelayedTriggeredAbility copy() {
        return new TheInnerLightDelayedTriggeredAbility(this);
    }

    @Override
    public boolean checkEventType(GameEvent event, Game game) {
        return event.getType() == GameEvent.EventType.DAMAGED_PLAYER;
    }

    @Override
    public boolean checkTrigger(GameEvent event, Game game) {
        DamagedPlayerEvent damageEvent = (DamagedPlayerEvent) event;
        Permanent damager = game.getPermanentOrLKIBattlefield(event.getSourceId());
        if (!damageEvent.isCombatDamage() || damager == null || !mor.refersTo(damager, game)) {
            return false;
        }
        getEffects().setValue("damage", event.getAmount());
        return true;
    }
}
